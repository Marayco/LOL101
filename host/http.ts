import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ProtocolError } from "../shared/protocol";
export async function body(req: IncomingMessage, maxBytes = 20000) {
  if (Number(req.headers["content-length"]) > maxBytes)
    throw new ProtocolError("BODY_TOO_LARGE", "Request is too large.", 413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes)
      throw new ProtocolError("BODY_TOO_LARGE", "Request is too large.", 413);
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new ProtocolError("INVALID_JSON", "Invalid request body.", 400);
  }
}
export function json(res: ServerResponse, value: unknown, code = 200) {
  jsonText(res, JSON.stringify(value), code);
}
/** Only pass verified JSON here; preserves packet bytes/checksum through both gateways. */
export function jsonText(res: ServerResponse, text: string, code = 200) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
}
export function failure(res: ServerResponse, error: unknown) {
  if (error instanceof ProtocolError)
    json(res, { code: error.code, error: error.message }, error.status);
  else if (error instanceof Error && error.name === "ZodError")
    json(
      res,
      {
        code: "INVALID_REQUEST",
        error: "The request does not match the protocol.",
      },
      400,
    );
  else
    json(
      res,
      {
        code: "INTERNAL_ERROR",
        error: "Operation failed. Inspect the host locally.",
      },
      500,
    );
}

export function withinRoot(
  root: string,
  candidate: string,
  paths: Pick<typeof path, "relative" | "isAbsolute"> = path,
) {
  const rel = paths.relative(root, candidate);
  return (
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !paths.isAbsolute(rel)
  );
}
