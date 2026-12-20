/* Auroral Basin: procedural block landscape and world queries. */

export const SIZE = 56;
export const SEA = 7.2;
export const HALF = SIZE / 2;
export const EYE = 1.7;
export const SPAWN_Z = HALF - 7;
export const PLATFORM_H = 14;
export const SPAWN_Y = PLATFORM_H + 1 + EYE;

/** The 8 hotbar slots. Blossom and wildflower stay scenery only. */
export const BLOCKS = [
  { id: "grass", name: "Grass", color: "#6fae4e", top: "#86c95f" },
  { id: "dirt", name: "Dirt", color: "#9a6b41", top: "#ab7d50" },
  { id: "stone", name: "Stone", color: "#9aa3ad", top: "#adb6bf" },
  { id: "sand", name: "Sand", color: "#e8d79a", top: "#f3e6b6" },
  { id: "wood", name: "Wood", color: "#7a5233", top: "#8d6340" },
  { id: "leaves", name: "Leaves", color: "#2f7d46", top: "#3f9a55" },
  { id: "glass", name: "Glass", color: "#bfe4f2", top: "#d6f0fa" },
  { id: "lamp", name: "Amber Lamp", color: "#f6e7c8", top: "#fff6e2" },
] as const;

/** Scenery-only block definitions, kept so trees, blossoms and flowers still render. */
export const SCENERY = [
  { id: "blossom", name: "Blossom", color: "#f2a8c0", top: "#fbc4d8" },
  { id: "flower", name: "Wildflower", color: "#e9d06a", top: "#f6e58c" },
] as const;

export type BlockId = (typeof BLOCKS)[number]["id"];
export type BlockDef = (typeof BLOCKS)[number];

export const BY_ID: Record<string, BlockDef> = Object.fromEntries(
  [...BLOCKS, ...SCENERY].map((b) => [b.id, b as BlockDef]),
) as Record<string, BlockDef>;

export const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
export const unkey = (k: string) => k.split(",").map(Number) as [number, number, number];

export type Grid = Map<string, string>;

export type Edit = {
  x: number;
  y: number;
  z: number;
  block: string;
  change: string;
  saved_at: string;
  id?: string;
  at?: number;
};

function noise(x: number, z: number) {
  return (
    Math.sin(x * 0.21) * Math.cos(z * 0.17) * 1.5 +
    Math.sin((x + z) * 0.07) * 2.1 +
    Math.sin(x * 0.05 - z * 0.09) * 1.3
  );
}

function riverCenter(z: number) {
  return Math.sin(z * 0.13) * 8.5 + Math.sin(z * 0.31) * 2.6;
}

/** Half width of the turquoise lake. Much wider than the channel it replaced. */
function lakeHalfWidth(z: number) {
  return 12.5 + Math.sin(z * 0.4) * 1.4 + Math.cos(z * 0.19) * 1.6;
}

function inLake(x: number, z: number) {
  return Math.abs(x - riverCenter(z)) < lakeHalfWidth(z);
}

export function buildTerrain(): { grid: Grid; spawn: { x: number; y: number; z: number } } {
  const grid: Grid = new Map();
  for (let x = -HALF; x < HALF; x++) {
    for (let z = -HALF; z < HALF; z++) {
      let h = 10 + noise(x, z);
      const bank = Math.abs(x - riverCenter(z));
      const halfW = lakeHalfWidth(z);
      if (bank < halfW) h = SEA - 3;
      else if (bank < halfW + 5) h = SEA + (bank - halfW) * 0.7;
      if (z < -14) {
        const m = (-14 - z) / 14;
        h += m * m * 17 + Math.abs(Math.sin(x * 0.35)) * m * 6;
      }
      // Flat grassy spawn platform: only 3 blocks ahead of the player.
      const onSpawn = Math.abs(x) <= 2 && z >= SPAWN_Z - 3 && z <= SPAWN_Z + 3;
      if (onSpawn) h = PLATFORM_H;
      if (z > HALF - 3 || x < -HALF + 2 || x > HALF - 3) h = Math.max(h, 13);

      const top = Math.round(h);
      if (top < SEA) {
        for (let y = 0; y <= Math.max(1, top); y++) grid.set(key(x, y, z), "sand");
        grid.set(key(x, Math.round(SEA), z), "water");
        continue;
      }
      const sandy = top <= SEA + 1.6;
      for (let y = 0; y <= top; y++) {
        let b: BlockId = "stone";
        if (y === top) b = sandy ? "sand" : top > 21 ? "stone" : "grass";
        else if (y > top - 3) b = sandy ? "sand" : "dirt";
        grid.set(key(x, y, z), b);
      }
      if (!sandy && top <= 19 && !onSpawn && (x * 7 + z * 13) % 11 === 0) grid.set(key(x, top + 1, z), "flower");
    }
  }

  const tree = (x: number, z: number, kind: "pine" | "blossom") => {
    let base = -1;
    for (let y = 36; y >= 0; y--) {
      const b = grid.get(key(x, y, z));
      if (b && b !== "water") {
        base = y;
        break;
      }
    }
    if (base < 0) return;
    const trunk = kind === "pine" ? 5 : 3;
    for (let i = 1; i <= trunk; i++) grid.set(key(x, base + i, z), "wood");
    if (kind === "pine") {
      for (let i = 0; i < 4; i++) {
        const r = 2 - Math.floor(i / 2);
        for (let dx = -r; dx <= r; dx++)
          for (let dz = -r; dz <= r; dz++) {
            if (Math.abs(dx) + Math.abs(dz) > r + 1) continue;
            grid.set(key(x + dx, base + trunk + i, z + dz), "leaves");
          }
      }
    } else {
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++)
          for (let dy = 0; dy <= 1; dy++) {
            if (Math.abs(dx) + Math.abs(dz) + dy * 2 > 4) continue;
            grid.set(key(x + dx, base + trunk + 1 + dy, z + dz), "blossom");
          }
    }
  };

  // Trees frame the valley edges; blossom clusters sit near the spawn view.
  for (let i = 0; i < 34; i++) {
    const x = Math.round(Math.sin(i * 2.3) * 23);
    const z = Math.round(Math.cos(i * 1.7) * 23);
    if (Math.abs(x - riverCenter(z)) < lakeHalfWidth(z) + 4) continue;
    if (Math.abs(x) < 4 && z > SPAWN_Z - 8) continue;
    const blossom = i % 3 === 0 || (Math.abs(x) > 12 && Math.abs(x) < 20);
    tree(x, z, blossom ? "blossom" : "pine");
  }
  for (const [x, z] of [
    [-9, 12], [9, 10], [-13, 2], [13, 0], [-7, -8], [8, -10],
  ]) {
    tree(x, z, "blossom");
  }
  return { grid, spawn: { x: 0.5, y: SPAWN_Y, z: SPAWN_Z + 0.5 } };
}

/** Highest solid block top under (x, z), or null when nothing solid is there. */
export function groundTop(grid: Grid, x: number, z: number, fromY: number): number | null {
  const bx = Math.floor(x);
  const bz = Math.floor(z);
  const start = Math.floor(fromY);
  for (let y = start; y >= start - 12; y--) {
    const b = grid.get(key(bx, y, bz));
    if (b && b !== "water") return y + 1;
  }
  return null;
}

export const isSolid = (grid: Grid, x: number, y: number, z: number) => {
  const b = grid.get(key(x, y, z));
  return !!b && b !== "water";
};
