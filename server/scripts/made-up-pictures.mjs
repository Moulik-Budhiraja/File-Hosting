// Screenshots of an app that doesn't exist, before and after a redesign, in
// light and dark. capture-screens.mjs fills its library with them.
import sharp from "sharp";

const PAINT = {
  light: {
    ground: "#ffffff",
    side: "#f3f5f6",
    raised: "#f3f5f6",
    ink: "#14232b",
    quiet: "#6c7a82",
    line: "#dde3e6",
    accent: "#0e7c86",
    soft: "#cfe6e7",
  },
  dark: {
    ground: "#11191d",
    side: "#182227",
    raised: "#1d292f",
    ink: "#eef4f5",
    quiet: "#93a3aa",
    line: "#2a383f",
    accent: "#3fb8c0",
    soft: "#1f474d",
  },
};
const HEIGHTS = [2.1, 3.4, 4.6, 4.9, 4.2, 2.9, 1.6, 0.8, 1.1, 2.3, 3.8, 5.1];
const PLACES = [
  ["North pier", "High at 6:40 PM", "4.9 m"],
  ["Lantern bay", "High at 6:52 PM", "4.6 m"],
  ["Old harbour", "High at 7:05 PM", "4.2 m"],
  ["Gull rock", "Low at 12:18 PM", "0.8 m"],
  ["Mill creek", "Low at 12:31 PM", "1.1 m"],
];

const text = (x, y, size, color, words, more = "") =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" ${more}>${words}</text>`;
const box = (x, y, width, height, color, radius = 0, more = "") =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${color}" ${more}/>`;
const BOLD = 'font-weight="700"';
const END = 'text-anchor="end"';

/** The height of the water over a day, as a smooth line. */
function tide(paint, x, y, width, height) {
  const step = width / (HEIGHTS.length - 1);
  const points = HEIGHTS.map((level, at) => [
    x + at * step,
    y + height - (level / 5.6) * height,
  ]);
  const line = points
    .slice(1)
    .map(([px, py], at) => {
      const [fx, fy] = points[at];
      const middle = (fx + px) / 2;
      return `C${middle} ${fy} ${middle} ${py} ${px} ${py}`;
    })
    .join("");
  const [first] = points;
  return `<path d="M${first[0]} ${first[1]}${line}L${x + width} ${y + height}L${x} ${y + height}Z" fill="${paint.soft}"/>
    <path d="M${first[0]} ${first[1]}${line}" fill="none" stroke="${paint.accent}" stroke-width="5"/>
    <circle cx="${points[3][0]}" cy="${points[3][1]}" r="11" fill="${paint.accent}" stroke="${paint.ground}" stroke-width="5"/>`;
}

function table(paint, x, y, width, rows, height = 44) {
  return Array.from({ length: rows }, (_, at) => {
    const [name, when, level] = PLACES[at % PLACES.length];
    const top = y + at * height;
    return `${box(x, top, width, height, "none", 0, `stroke="${paint.line}" stroke-width="2"`)}
      ${text(x + 16, top + height / 2 + 6, 17, paint.ink, name)}
      ${text(x + width * 0.45, top + height / 2 + 6, 17, paint.ink, when)}
      ${text(x + width - 16, top + height / 2 + 6, 17, paint.ink, level, END)}`;
  }).join("");
}

function sidebar(paint, height, current) {
  return `${box(0, 0, 260, height, paint.side)}
    ${text(32, 62, 24, paint.ink, "Tidewater", BOLD)}
    ${["Today", "Places", "Report"]
      .map(
        (name, at) =>
          `${name === current ? box(16, 96 + at * 52, 228, 44, paint.soft, 10) : ""}
          ${text(32, 125 + at * 52, 18, name === current ? paint.ink : paint.quiet, name)}`,
      )
      .join("")}`;
}

function oldFrame(paint, height, current) {
  return `${box(0, 0, 1440, 64, paint.accent)}
    ${text(32, 41, 22, "#ffffff", "TIDEWATER", BOLD)}
    ${text(1408, 40, 17, "#ffffff", "Today | Places | Report | Settings | Help", END)}
    ${text(40, 124, 26, paint.ink, current, BOLD)}`;
}

/** Each of them gets its colours and says how large it is. */
const SCREENS = {
  today: {
    before: (paint) => ({
      size: [1440, 900],
      body: `${oldFrame(paint, 900, "Tide times for today")}
        ${table(paint, 40, 160, 1360, 14, 48)}`,
    }),
    after: (paint) => ({
      size: [1440, 900],
      body: `${sidebar(paint, 900, "Today")}
        ${text(320, 118, 22, paint.quiet, "North pier")}
        ${text(320, 190, 64, paint.ink, "High at 6:40 PM", BOLD)}
        ${tide(paint, 320, 270, 1060, 330)}
        ${PLACES.slice(1)
          .map(
            ([name, when, level], at) =>
              `${box(320 + at * 270, 670, 250, 160, paint.raised, 18)}
              ${text(344 + at * 270, 712, 18, paint.quiet, name)}
              ${text(344 + at * 270, 764, 36, paint.ink, level, BOLD)}
              ${text(344 + at * 270, 802, 18, paint.quiet, when)}`,
          )
          .join("")}`,
    }),
  },
  places: {
    before: (paint) => ({
      size: [1440, 900],
      body: `${oldFrame(paint, 900, "Places")}
        ${Array.from({ length: 12 }, (_, at) => {
          const [x, y] = [40 + (at % 4) * 344, 160 + Math.floor(at / 4) * 236];
          return `${box(x, y, 328, 220, "none", 0, `stroke="${paint.line}" stroke-width="2"`)}
            ${text(x + 16, y + 34, 18, paint.ink, PLACES[at % 5][0], BOLD)}
            ${text(x + 16, y + 66, 16, paint.quiet, PLACES[at % 5][1])}`;
        }).join("")}`,
    }),
    after: (paint) => ({
      size: [1440, 900],
      body: `${box(0, 0, 1440, 900, paint.soft)}
        <path d="M520 160C700 60 900 150 1020 120S1330 210 1300 390 1390 640 1220 740 900 700 760 800 460 760 500 560 380 260 520 160Z" fill="${paint.ground}"/>
        ${sidebar(paint, 900, "Places")}
        ${[
          [640, 250],
          [1010, 220],
          [1190, 470],
          [860, 640],
          [600, 560],
        ]
          .map(
            ([x, y], at) =>
              `<circle cx="${x}" cy="${y}" r="13" fill="${paint.accent}"/>
              ${text(x + 26, y + 7, 21, paint.ink, PLACES[at][0], BOLD)}
              ${text(x + 26, y + 34, 18, paint.quiet, PLACES[at][2])}`,
          )
          .join("")}`,
    }),
  },
  // This one got shorter, so the two go next to each other.
  report: {
    before: (paint) => ({
      size: [1440, 1960],
      body: `${oldFrame(paint, 1960, "Report for this week")}
        ${table(paint, 40, 160, 1360, 18)}
        ${text(40, 1030, 26, paint.ink, "Report for last week", BOLD)}
        ${table(paint, 40, 1066, 1360, 18)}`,
    }),
    after: (paint) => ({
      size: [1440, 1240],
      body: `${sidebar(paint, 1240, "Report")}
        ${text(320, 130, 48, paint.ink, "This week", BOLD)}
        ${tide(paint, 320, 200, 1060, 330)}
        ${table(paint, 320, 610, 1060, 9, 60)}`,
    }),
  },
  phone: {
    before: (paint) => ({
      size: [780, 1688],
      body: `${box(0, 0, 780, 150, paint.accent)}
        ${text(40, 116, 34, "#ffffff", "TIDEWATER", BOLD)}
        ${table(paint, 30, 190, 720, 14, 100)}`,
    }),
    after: (paint) => ({
      size: [780, 1688],
      body: `${text(48, 180, 34, paint.quiet, "North pier")}
        ${text(48, 268, 76, paint.ink, "6:40 PM", BOLD)}
        ${tide(paint, 0, 360, 780, 420)}
        ${PLACES.slice(1)
          .map(
            ([name, when, level], at) =>
              `${text(48, 900 + at * 170, 36, paint.ink, name, BOLD)}
              ${text(48, 948 + at * 170, 30, paint.quiet, when)}
              ${text(732, 924 + at * 170, 40, paint.ink, level, END)}`,
          )
          .join("")}`,
    }),
  },
};

/** A PNG of one screen: "today", "places", "report" or "phone". */
export function madeUpPicture(screen, age, look) {
  const paint = PAINT[look];
  const { size, body } = SCREENS[screen][age](paint);
  const [width, height] = size;
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif">
        ${box(0, 0, width, height, paint.ground)}${body}
      </svg>`,
    ),
  )
    .png()
    .toBuffer();
}
