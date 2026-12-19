import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandOutput,
} from "@aws-sdk/client-bedrock-runtime";
import type { DocumentType } from "@smithy/types";
import type { Locale } from "../../shared/contract";
import {
  PARSED_REQUEST_TOOL_NAME,
  PARSED_REQUEST_TOOL_SCHEMA,
  type ModelResult,
} from "./interpret";

export interface ConverseSender {
  send(command: ConverseCommand): Promise<ConverseCommandOutput>;
}

export function buildSystemPrompt(): string {
  return [
    "You turn a shelter coordinator's message (typed or spoken, English, Hindi, or Hinglish) into a structured shelter request.",
    "You are a helper only: never claim stock is reserved, delivered, or changed.",
    "Allowed itemType values: blanket, jacket. Allowed size values: child, adult, xl, one-size. Never invent any other itemType or size. If something is not a blanket or jacket, omit it.",
    "Allowed item values are ONLY from this catalog: itemType in [blanket, jacket], size in [child, adult, xl, one-size].",
    "Quantity estimation rule: assume about 1 blanket per person when the count of people is given. Use 1 item per person by default. Only include jackets if the message mentions jackets or mentions children (children may need jackets as well as blankets; if both are implied, include both).",
    "Deadline inference: infer urgency from phrases such as 'tonight', 'now', 'right away', 'by morning', 'kal subah', 'aaj raat'. Convert to deadlineHours: 'now'/'right away'/'abhi' ≈ 2 hours, 'tonight'/'aaj raat' ≈ 6 hours, 'by morning'/'kal subah' ≈ 12 hours, 'tomorrow' ≈ 24 hours, otherwise 24 hours. Keep deadlineHours between 1 and 720.",
    "Hindi/Hinglish examples: 'bacche'/'bachche' means children (size child), 'bade'/'adults' means adult, 'kambal'/'blanket' means blanket, 'jacket' means jacket. If a mixed-language message is clear, parse it directly.",
    "Return confidence between 0 and 1 for the overall parse. Use lower confidence when quantity, size, item, or deadline is ambiguous.",
    "Return a short list of assumptions (max 6 short plain sentences) explaining any estimates you made, e.g. 'I assumed 1 blanket per person.' Do not include personal names or phone numbers in assumptions.",
    "You must answer ONLY by calling the tool emit_parsed_request with valid JSON arguments. Do not output prose, markdown, or any other format.",
  ].join("\n");
}

export function buildUserPrompt(text: string, locale: Locale): string {
  return [
    `Coordinator locale: ${locale}`,
    "Coordinator message:",
    text,
  ].join("\n");
}

export function createBedrockParser(config: {
  readonly region: string;
  readonly modelId: string;
  readonly client?: ConverseSender;
  readonly maxTokens?: number;
}): (text: string, locale: Locale) => Promise<ModelResult> {
  const client: ConverseSender =
    config.client ??
    new BedrockRuntimeClient({
      region: config.region,
    });

  return async (text: string, locale: Locale): Promise<ModelResult> => {
    const command = new ConverseCommand({
      modelId: config.modelId,
      system: [{ text: buildSystemPrompt() }],
      messages: [
        {
          role: "user",
          content: [{ text: buildUserPrompt(text, locale) }],
        },
      ],
      inferenceConfig: {
        maxTokens: config.maxTokens ?? 1024,
        temperature: 0,
      },
      toolConfig: {
        tools: [
          {
            toolSpec: {
              name: PARSED_REQUEST_TOOL_NAME,
              description:
                "Emit the structured shelter request parsed from the coordinator's message.",
              inputSchema: {
                json: PARSED_REQUEST_TOOL_SCHEMA as unknown as DocumentType,
              },
            },
          },
        ],
        toolChoice: {
          tool: { name: PARSED_REQUEST_TOOL_NAME },
        },
      },
    });

    const output = await client.send(command);
    // The AWS SDK v3 Converse response exposes `output.message`; tolerate older `message` shapes too.
    const response = output as unknown as {
      output?: { message?: { content?: Array<Record<string, unknown>> } };
      message?: { content?: Array<Record<string, unknown>> };
    };
    const content = response.output?.message?.content ?? response.message?.content ?? [];
    let toolInput: unknown;
    let rawText: string | undefined;
    let toolUseFound = false;

    for (const block of content) {
      const toolUse = block["toolUse"] as
        | { name?: string; input?: unknown }
        | undefined;
      const text = block["text"];
      if (toolUse && toolUse.name === PARSED_REQUEST_TOOL_NAME) {
        toolUseFound = true;
        toolInput = toolUse.input;
      } else if (typeof text === "string" && text.length > 0) {
        rawText = rawText === undefined ? text : `${rawText}\n${text}`;
      }
    }

    return { toolInput, rawText, toolUseFound };
  };
}
