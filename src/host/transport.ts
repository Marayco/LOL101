import { ProtocolError, type ConnectionStatus } from "../../shared/protocol";
export interface PlayerTransport {
  connection(): Promise<ConnectionStatus>;
  post<T>(path: string, body: unknown): Promise<T>;
}
async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch("/api" + path, {
    method,
    headers: {
      "X-101-Client": "protocol-v1",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  const value = await response.json();
  if (!response.ok)
    throw new ProtocolError(
      value.code ?? "HOST_ERROR",
      value.error ?? "Host request failed.",
      response.status,
    );
  return value;
}
export const playerTransport: PlayerTransport = {
  connection: () => request("/connection"),
  post: (path, body) => request(path, "POST", body),
};
