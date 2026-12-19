import { describe, expect, it } from "vitest";
import type { ConverseCommand, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { buildSystemPrompt, createBedrockParser, type ConverseSender } from "./bedrock";

function fakeClient(content: Array<Record<string, unknown>>): {
  client: ConverseSender;
  commands: ConverseCommand[];
} {
  const commands: ConverseCommand[] = [];
  return {
    commands,
    client: {
      async send(command) {
        commands.push(command);
        return {
          $metadata: {},
          output: { message: { role: "assistant", content } },
        } as unknown as ConverseCommandOutput;
      },
    },
  };
}

describe("Bedrock Converse parser", () => {
  it("sends the catalog, rules and ParsedRequest tool schema and reads toolUse input", async () => {
    const { client, commands } = fakeClient([
      {
        toolUse: {
          toolUseId: "tool-1",
          name: "emit_parsed_request",
          input: {
            items: [{ itemType: "blanket", size: "child", qty: 30, deadlineHours: 6 }],
            confidence: 0.9,
            assumptions: ["I assumed 1 blanket per person."],
          },
        },
      },
    ]);
    const parser = createBedrockParser({
      region: "us-east-1",
      modelId: "test-model",
      client,
    });

    const result = await parser("30 people arriving tonight, mostly kids", "en-IN");
    expect(result.toolUseFound).toBe(true);
    expect(result.toolInput).toEqual({
      items: [{ itemType: "blanket", size: "child", qty: 30, deadlineHours: 6 }],
      confidence: 0.9,
      assumptions: ["I assumed 1 blanket per person."],
    });

    expect(commands).toHaveLength(1);
    const input = commands[0]?.input;
    expect(input?.modelId).toBe("test-model");
    expect(input?.messages?.[0]?.content?.[0]).toMatchObject({
      text: expect.stringContaining("30 people arriving tonight"),
    });
    const tool = input?.toolConfig?.tools?.[0]?.toolSpec;
    expect(tool?.name).toBe("emit_parsed_request");
    expect(input?.toolConfig?.toolChoice).toEqual({
      tool: { name: "emit_parsed_request" },
    });

    const schema = JSON.stringify(tool?.inputSchema?.json);
    expect(schema).toContain('"blanket"');
    expect(schema).toContain('"jacket"');
    expect(schema).toContain('"child"');
    expect(schema).toContain('"one-size"');
    expect(schema).toContain("deadlineHours");
    expect(schema).toContain("assumptions");

    const system = input?.system?.[0]?.text ?? "";
    expect(system).toContain("blanket, jacket");
    expect(system).toContain("Hindi");
    expect(system).toContain("Hinglish");
    expect(system).toContain("about 1 blanket per person");
    expect(system).toContain("ONLY from this catalog");
  });

  it("returns rawText when the model did not use the tool", async () => {
    const { client } = fakeClient([{ text: "not json" }]);
    const parser = createBedrockParser({
      region: "us-east-1",
      modelId: "test-model",
      client,
    });
    const result = await parser("hello", "en-IN");
    expect(result.toolUseFound).toBe(false);
    expect(result.rawText).toBe("not json");
  });

  it("system prompt describes deadline inference examples", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("tonight");
    expect(prompt).toContain("by morning");
    expect(prompt).toContain("confidence");
  });
});
