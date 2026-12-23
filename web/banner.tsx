// A tiny ANSI-style character set. Each bit is one square in a 7 × 9 glyph.
const letters = [
  [99, 115, 123, 127, 111, 103, 99, 99, 99],
  [31, 31, 14, 14, 14, 14, 14, 31, 31],
  [62, 127, 99, 96, 111, 111, 99, 127, 62],
  [99, 99, 99, 127, 127, 99, 99, 99, 99],
  [127, 127, 28, 28, 28, 28, 28, 28, 28],
  [99, 99, 99, 107, 107, 107, 127, 119, 54],
  [31, 31, 14, 14, 14, 14, 14, 31, 31],
  [126, 127, 99, 99, 127, 126, 110, 103, 99],
  [127, 127, 96, 126, 126, 96, 96, 127, 127],
];

function logotype() {
  const rows = Array<string>(9).fill("");
  let offset = 0;
  for (const letter of letters) {
    if (letter[0] === 31) offset -= 2; // The narrow I uses only the low five bits.
    letter.forEach((bits, y) => {
      for (let x = 0; x < 7; x++)
        if (bits & (64 >> x)) rows[y] += `M${x + offset} ${y}h1v1h-1z`;
    });
    offset += 8.5;
  }
  return rows;
}
const logo = logotype();
const stripes = [
  "#edffff",
  "#c3ffff",
  "#8effff",
  "#53fafa",
  "#15dfef",
  "#09aaca",
  "#1387bf",
  "#4477eb",
  "#846fff",
];

// Group identical ink into a single SVG path per color and layer.
function panorama() {
  let seed = 1994;
  function roll(n: number) {
    seed = (seed * 16807) % 2147483647;
    return seed % n;
  }
  const layers: Record<string, string>[] = [{}];
  function rect(x: number, y: number, w: number, h: number, color: string) {
    const layer = layers.at(-1)!;
    layer[color] = (layer[color] ?? "") + `M${x} ${y}h${w}v${h}h-${w}z`;
  }
  const sky = "#080b22",
    violet = "#7661df",
    gold = "#ffcf68",
    ice = "#60f5ff";
  for (let i = 0; i < 140; i++) {
    const x = roll(320),
      y = roll(93);
    const c = [violet, ice, "#423f8b", "#b1b9ff"][roll(4)]!;
    rect(x, y, 1, 1, c);
    if (i % 12 === 0) {
      rect(x - 1, y, 3, 1, c);
      rect(x, y - 1, 1, 3, c);
    }
  }
  layers.push({});
  for (let y = -9; y <= 9; y++) {
    const half = Math.round(Math.sqrt(90 - y * y));
    rect(64 - half, 69 + y, 2 * half, 1, gold);
    if (y < 6) {
      const cut = Math.round(Math.sqrt(97 - (y + 4) ** 2));
      rect(69 - cut, 69 + y, 2 * cut, 1, sky);
    }
  }
  for (let i = 0; i < 35; i++)
    rect(roll(320), 88 + roll(13), 3 + roll(20), 1, "#272264");
  const base = 113;
  function drawCityDepths() {
    for (const depth of [0, 1, 2]) {
      layers.push({});
      const ink = ["#362579", "#201b57", "#080c27"][depth]!;
      const rim = ["#6543be", "#6855df", "#2285a6"][depth]!;
      for (let x = -4; x < 320;) {
        const width = 6 + roll(9) + depth * 2;
        const h =
          6 +
          roll(22 - depth * 5) +
          Math.round((14 * Math.abs(x - 160)) / 160) -
          depth * 4;
        const y = base - h;
        rect(x, y, width, h, ink);
        rect(x, y, width, 1, rim);
        rect(x, y, 1, h, rim);
        if (roll(3) === 0) {
          rect(x + 2, y - 2, width - 4, 2, ink);
          rect(x + 4, y - 6, 1, 5, rim);
          rect(x + 4, y - 7, 1, 1, "#ff8097");
        }
        for (let i = x + 2; i < x + width - 1; i += 3)
          for (let j = y + 2; j < base - 1; j += 3) {
            if (roll(4) === 0)
              rect(i, j, 2, 1, roll(6) === 0 ? gold : roll(3) ? rim : ice);
          }
        x += width + roll(3);
      }
    }
  }
  drawCityDepths();
  layers.push({});
  for (let y = 0; y < 42; y++) {
    const w = Math.floor(y / 5);
    rect(252 - w, 69 + y, 2 * w + 1, 1, sky);
    rect(252 - w, 69 + y, 1, 1, ice);
    rect(252 + w, 69 + y, 1, 1, violet);
    if (y % 5 === 0) rect(252 - w, 69 + y, 2 * w + 1, 1, "#599aea");
    rect(252 + Math.round((((y % 10) - 5) * w) / 5), 69 + y, 1, 1, "#599aea");
  }
  for (const side of [-1, 1])
    for (const r of [6, 10, 14])
      for (let i = -r; i <= r; i++) {
        rect(
          252 + side * Math.round(Math.sqrt(r * r - (i * 0.7) ** 2)),
          69 + Math.round(i * 0.7),
          1,
          1,
          r === 14 ? violet : ice,
        );
      }
  rect(251, 67, 3, 5, gold);
  rect(250, 68, 5, 3, gold);
  rect(252, 69, 1, 1, "#fff");
  layers.push({});
  rect(0, base, 320, 1, "#486fb1");
  for (let i = 0; i < 220; i++)
    rect(
      roll(320),
      114 + roll(12),
      1 + roll(6),
      1,
      ["#1d1b55", "#363389", "#1a5473", "#272361"][roll(4)]!,
    );
  for (let i = 0; i < 24; i++)
    rect(245 + roll(13), 114 + roll(10), 1 + roll(5), 1, i % 4 ? violet : ice);
  return (
    <svg viewBox="0 0 320 128" shapeRendering="crispEdges">
      {layers.map((layer, i) => (
        <g key={i}>
          {Object.entries(layer).map(([color, d]) => (
            <path key={color} fill={color} d={d} />
          ))}
        </g>
      ))}
    </svg>
  );
}
const skyline = panorama();

export function Banner({ name }: { name: string }) {
  return (
    <div className="banner" aria-hidden="true">
      {skyline}
      {name === "Nightwire BBS" ? (
        <svg viewBox="0 0 320 128" className="wordmark">
          <g transform="translate(27 11) scale(3.82 3.7) skewX(-12)">
            <path
              transform="translate(.8 1)"
              fill="#35237c"
              stroke="#35237c"
              strokeWidth=".35"
              d={logo.join("")}
            />
            {logo.map((d, i) => (
              <path
                key={i}
                fill={stripes[i]}
                stroke={stripes[i]}
                strokeWidth=".025"
                d={d}
              />
            ))}
          </g>
          <text
            x="160"
            y="57"
            fill="#bcb7ff"
            textAnchor="middle"
            fontSize="5.5"
            fontWeight="bold"
            letterSpacing="2.6"
          >
            BULLETIN BOARD SYSTEM
          </text>
          <path d="M68 55h25m132 0h25" stroke="#675dce" />
        </svg>
      ) : (
        name.length <= 40 && <strong>{name}</strong>
      )}
    </div>
  );
}
