import { PutCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  API_ROUTES,
  GenerateOfferRequestSchema,
  type Offer,
} from "../../shared/contract";
import { resolveContext } from "../domain/context";
import { DomainNotFoundError } from "../domain/errors";
import { buildEvent } from "../domain/events";
import { startOfferHoldTimer } from "../domain/holdTimer";
import {
  createOfferFromRankedCandidates,
  findBestOffer,
  type MatchCandidate,
} from "../domain/matching";
import { replayIfStored } from "../domain/tx";
import type { AppEnv } from "../lib/env";
import {
  getUser,
  okMutation,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../lib/http";
import { requireRole } from "../lib/roles";

const route = API_ROUTES.generateOffer;

async function writeOfferRankedEvent(input: {
  readonly offer: Offer;
  readonly candidates: readonly MatchCandidate[];
  readonly actor: string;
  readonly idempotencyKey: string;
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly now: number;
}): Promise<void> {
  if (input.candidates.length <= 1) {
    return;
  }
  const event = buildEvent({
    entityId: input.offer.offerId,
    type: "OFFER_RANKED",
    actor: input.actor,
    after: {
      offerId: input.offer.offerId,
      idempotencyKey: input.idempotencyKey,
      candidates: input.candidates.slice(0, 3).map((candidate) => ({
        bundleId: candidate.bundle.bundleId,
        pointId: candidate.point.id,
        shelterId: candidate.need.shelterId,
        itemKey: candidate.need.itemKey,
        qty: candidate.qty,
        score: candidate.score,
        factors: candidate.factors,
        reason: candidate.reason,
      })),
    },
    now: input.now,
  });
  try {
    await input.ddb.send(
      new PutCommand({
        TableName: input.env.TABLE_EVENTS,
        Item: event,
      }),
    );
  } catch (error) {
    console.error("Failed to write OFFER_RANKED event", error);
  }
}

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const body = parseBody(event, GenerateOfferRequestSchema);
  const idempotencyKey = requireIdempotencyKey(event);
  const { ddb, env, now } = resolveContext();

  const replay = await replayIfStored<Offer>(
    ddb,
    env,
    idempotencyKey,
  );
  if (replay !== undefined) {
    return okMutation(replay);
  }

  const candidates = await findBestOffer(
    {
      volunteerLat: body.lat,
      volunteerLng: body.lng,
      now,
    },
    { ddb, env, now },
  );
  if (candidates.length === 0) {
    throw new DomainNotFoundError(
      "No matching bundle is available",
      "NO_MATCH",
    );
  }

  const result = await createOfferFromRankedCandidates(
    {
      candidates,
      volunteerId: user.userId,
      idempotencyKey,
    },
    { ddb, env, now },
  );
  if (!result.replayed) {
    await startOfferHoldTimer({
      offerId: result.result.offerId,
      holdSeconds: env.HOLD_SECONDS,
      ddb,
      env,
      now,
    });
    await writeOfferRankedEvent({
      offer: result.result,
      candidates,
      actor: user.userId,
      idempotencyKey,
      ddb,
      env,
      now,
    });
  }
  return okMutation(result);
});
