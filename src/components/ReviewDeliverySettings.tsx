import { useState } from "react";
import { Dialog } from "./Dialog";
import type {
  ReviewDeliveryBridge,
  ReviewDeliveryStatus,
} from "../../shared/review-delivery";

export function ReviewDeliverySettings({
  bridge,
  status,
}: {
  bridge: ReviewDeliveryBridge;
  status: ReviewDeliveryStatus;
}) {
  const [open, setOpen] = useState(false),
    [webhook, setWebhook] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  async function action(run: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await run();
    } catch {
      setError("Could not save delivery settings. Your answers remain saved.");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button className="secondary" onClick={() => setOpen(true)}>
        Discord ZIPs · {status.enabled ? "On" : "Off"}
      </button>
      {open && (
        <Dialog
          title="Completed review ZIPs"
          onClose={() => {
            setOpen(false);
            setWebhook("");
          }}
        >
          <div className="updates-dialog connection-dialog">
            <p role="status">{status.message}</p>
            <p>
              After you finish a new batch, send one ZIP with all saved answer
              revisions, original stills and provenance to your Discord channel.
              Earlier completed batches stay on this computer. Retained queued
              ZIPs resume when you enable delivery.
            </p>
            <p>
              Original answers and backups remain locked here. This does not
              start training or announce new batches.
            </p>
            {error && <p role="alert">{error}</p>}
            {status.supported ? (
              <>
                <label htmlFor="review-delivery-webhook">
                  Private Discord webhook
                </label>
                <input
                  id="review-delivery-webhook"
                  className="update-token"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={webhook}
                  onChange={(e) => setWebhook(e.target.value)}
                  placeholder="https://discord.com/api/webhooks/…"
                />
                <p>
                  Saved encrypted on this PC. Saving the webhook leaves delivery
                  off. Enable below only when this channel should receive your
                  review images and answers.
                </p>
                <button
                  className="secondary full"
                  disabled={pending || !webhook.trim() || status.enabled}
                  onClick={() => {
                    const value = webhook.trim();
                    setWebhook("");
                    void action(() => bridge.configure(value));
                  }}
                >
                  Save private webhook
                </button>
                {status.configured && (
                  <button
                    className={
                      status.enabled ? "secondary full" : "primary full"
                    }
                    disabled={pending}
                    onClick={() =>
                      void action(() => bridge.enable(!status.enabled))
                    }
                  >
                    {status.enabled
                      ? "Turn off ZIP delivery"
                      : "Enable ZIP delivery"}
                  </button>
                )}
                <p>
                  {status.queued} ZIPs retained in the local outbox. An
                  uncertain send requires checking Discord before confirming
                  Retry in completed history.
                </p>
              </>
            ) : (
              <p>
                Automatic ZIP delivery is available in the installed Windows
                app. Export completed ZIPs manually here.
              </p>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
