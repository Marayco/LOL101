import { expect, it } from "vitest";
import { readReviewResponse, REVIEW_PACKET_LIMIT } from "./review-inbox";
const hash = async (text: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
it("verifies streamed packet bytes before decoding JSON", async () => {
  const text = '{"review":"caf\u00e9"}';
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, 8));
      c.enqueue(bytes.slice(8));
      c.close();
    },
  });
  expect(
    await readReviewResponse(
      new Response(stream),
      await hash(text),
      bytes.length,
    ),
  ).toEqual({ review: "caf\u00e9" });
  await expect(
    readReviewResponse(new Response(text), "a".repeat(64)),
  ).rejects.toThrow("checksum");
  await expect(
    readReviewResponse(new Response(text), await hash(text), bytes.length + 1),
  ).rejects.toThrow("Incomplete");
  await expect(
    readReviewResponse(new Response("{"), await hash("{")),
  ).rejects.toThrow();
});
it("cancels oversized and interrupted downloads without exposing a partial review", async () => {
  let canceled = false;
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(REVIEW_PACKET_LIMIT + 1));
    },
    cancel() {
      canceled = true;
    },
  });
  await expect(
    readReviewResponse(new Response(stream), "a".repeat(64)),
  ).rejects.toThrow("25 MB");
  expect(canceled).toBe(true);
  const interrupted = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"review":'));
      c.error(new Error("connection lost"));
    },
  });
  await expect(
    readReviewResponse(new Response(interrupted), "a".repeat(64)),
  ).rejects.toThrow("connection lost");
});
