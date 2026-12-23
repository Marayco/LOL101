import { useState, type CSSProperties } from "react";
import roster from "../../shared/champions.json";
import { champion } from "../domain/catalog";
const dataDragon = "https://ddragon.leagueoflegends.com/cdn";
const classHues: Record<string, number> = {
  Assassin: 350,
  Fighter: 24,
  Mage: 268,
  Marksman: 44,
  Support: 164,
  Tank: 208,
};
/**
 * Champion image from Riot's Data Dragon, over a tile with the champion's
 * initials. The tile stays visible while the image loads or when offline.
 */
export function ChampionArt({
  id,
  size = "icon",
}: {
  id: string;
  size?: "icon" | "card";
}) {
  const [failed, setFailed] = useState<string>();
  const { name, tags } = champion(id);
  const src =
    size === "card"
      ? `${dataDragon}/img/champion/loading/${id}_0.jpg`
      : `${dataDragon}/${roster.patch}/img/champion/${id}.png`;
  const initials = name
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase())
    .slice(0, 2)
    .join("");
  return (
    <span
      className={`champion-art ${size}`}
      style={{ "--hue": classHues[tags[0]] ?? 200 } as CSSProperties}
      aria-hidden="true"
    >
      {initials}
      {failed !== src && (
        <img
          key={src}
          src={src}
          alt=""
          loading={size === "icon" ? "lazy" : undefined}
          referrerPolicy="no-referrer"
          onError={() => setFailed(src)}
        />
      )}
    </span>
  );
}
