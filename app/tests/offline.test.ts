import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { enqueue, listQueue, removeQueued, syncQueue, type QueuedPunch } from "../src/lib/offline";

const base = { user_id: "u1", site_id: null, latitude: null, longitude: null, accuracy: null, photo: null };
const isNet = (e: unknown) => String((e as Error).message).includes("Failed to fetch");

describe("offline queue", () => {
  beforeEach(async () => { for (const p of await listQueue()) await removeQueued(p.id); });

  it("sends punches oldest first and empties the queue", async () => {
    await enqueue({ ...base, id: "b", event_type: "EXIT", device_time: "2026-12-17T17:00:00Z" });
    await enqueue({ ...base, id: "a", event_type: "ENTRY", device_time: "2026-12-17T08:00:00Z" });
    const sent: string[] = [];
    const r = await syncQueue("u1", async p => { sent.push(p.id); }, isNet);
    expect(sent).toEqual(["a", "b"]);
    expect(r).toEqual({ sent: 2, failed: 0, pending: 0, offline: false });
    expect(await listQueue("u1")).toHaveLength(0);
  });

  it("keeps everything when the network is still down", async () => {
    await enqueue({ ...base, id: "a", event_type: "ENTRY", device_time: "2026-12-17T08:00:00Z" });
    const r = await syncQueue("u1", async () => { throw new TypeError("Failed to fetch"); }, isNet);
    expect(r.offline).toBe(true);
    expect((await listQueue("u1"))[0].error).toBeNull();
  });

  it("keeps a refused punch with the server's reason and stops there", async () => {
    await enqueue({ ...base, id: "a", event_type: "ENTRY", device_time: "2026-12-17T08:00:00Z" });
    await enqueue({ ...base, id: "b", event_type: "EXIT", device_time: "2026-12-17T17:00:00Z" });
    const sent: string[] = [];
    const r = await syncQueue("u1", async (p: QueuedPunch) => { if (p.id === "a") throw new Error("Vous avez déjà pointé votre entrée."); sent.push(p.id); }, isNet);
    expect(r).toMatchObject({ sent: 0, failed: 1 });
    expect(sent).toEqual([]);
    const q = await listQueue("u1");
    expect(q.map(x => x.id)).toEqual(["a", "b"]);
    expect(q[0].error).toContain("déjà pointé");
  });

  it("only syncs the signed-in user's punches", async () => {
    await enqueue({ ...base, id: "x", user_id: "u2", event_type: "ENTRY", device_time: "2026-12-17T08:00:00Z" });
    const r = await syncQueue("u1", async () => undefined, isNet);
    expect(r.sent).toBe(0);
    expect(await listQueue("u2")).toHaveLength(1);
  });
});
