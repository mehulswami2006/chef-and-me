import { asc, inArray, isNull, outbox, type AppDb } from "@chef-and-me/db";

export interface OutboxInput {
  eventType: string;
  room: string;
  payload: Record<string, unknown>;
}

export interface RealtimeEmitter {
  to: (room: string) => {
    emit: (event: string, payload: unknown) => void;
  };
}

export async function enqueueOutboxEvents(
  tx: AppDb,
  events: OutboxInput[],
): Promise<void> {
  if (events.length === 0) return;
  await tx.insert(outbox).values(
    events.map((e) => ({
      eventType: e.eventType,
      room: e.room,
      payload: e.payload,
    })),
  );
}

export async function flushOutbox(
  db: AppDb,
  emitter: RealtimeEmitter | null,
): Promise<number> {
  const pending = await db
    .select()
    .from(outbox)
    .where(isNull(outbox.publishedAt))
    .orderBy(asc(outbox.id))
    .limit(100);

  if (pending.length === 0) return 0;

  if (emitter) {
    for (const row of pending) {
      emitter.to(row.room).emit(row.eventType, row.payload);
    }
  }

  const ids = pending.map((r) => r.id);
  await db
    .update(outbox)
    .set({ publishedAt: new Date() })
    .where(inArray(outbox.id, ids));

  return pending.length;
}
