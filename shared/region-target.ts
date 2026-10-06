import type { VerificationBundle } from "./verification";
type Region = NonNullable<
  VerificationBundle["frames"][number]["regionReview"]
>["regions"][number];
/** Keep the original pointer endpoint; never infer human object bounds/anchors. */
export function regionTarget(region: Region) {
  const above = region.y >= 0.05;
  return {
    x: region.x + region.width / 2,
    y: above ? region.y : region.y + region.height,
    startY: above ? region.y - 0.04 : region.y + region.height + 0.04,
  };
}
