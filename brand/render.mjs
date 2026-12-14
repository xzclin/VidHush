import fs from "node:fs";
import { Resvg } from "@resvg/resvg-js";

const body = `
  <rect x="300" y="470" width="424" height="340" rx="88"/>
  <path d="M382 470 V372 a130 130 0 0 1 260 0 V470" fill="none" stroke-width="70" stroke-linecap="round"/>
`;
const play = `<path d="M486 566 C486 552 501 544 513 551 L628 623 C640 630 640 648 628 655 L513 727 C501 734 486 726 486 712 Z" fill="{bg}"/>`;

function svg({ bg, glyph, glyphRule, mark }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="38%" r="75%">
      <stop offset="0%" stop-color="${bg[0]}"/>
      <stop offset="100%" stop-color="${bg[1]}"/>
    </radialGradient>
    <linearGradient id="glyphGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#8E7BFF"/>
      <stop offset="100%" stop-color="#22D3A6"/>
    </linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2A2A2E"/>
      <stop offset="100%" stop-color="#0C0C0E"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="1024" height="1024" rx="232" fill="url(#bgGrad)"/>
  ${bg[0] === "#FFFFFF" ? "" : '<rect x="3" y="3" width="1018" height="1018" rx="229" fill="none" stroke="url(#edge)" stroke-width="6"/>'}
  <g fill="${glyphRule}" stroke="${glyphRule}" ${mark}>
    ${body}
  </g>
  ${play.replace("{bg}", bg[2])}
</svg>`;
}

const variants = {
  "logo-dark": { bg: ["#17181C", "#08090A", "#08090A"], glyphRule: "#FFFFFF", glyph: "#FFFFFF", mark: "" },
  "logo-light": { bg: ["#FFFFFF", "#F2F3F5", "#FFFFFF"], glyphRule: "#0A0A0B", glyph: "#0A0A0B", mark: "" },
  "logo-gradient": { bg: ["#17181C", "#08090A", "#08090A"], glyphRule: "url(#glyphGrad)", glyph: "#fff", mark: "" },
};

for (const [name, v] of Object.entries(variants)) {
  const s = svg(v);
  fs.writeFileSync(`brand/${name}.svg`, s);
  const png = new Resvg(s, { fitTo: { mode: "width", value: 1024 } }).render().asPng();
  fs.writeFileSync(`brand/${name}.png`, png);
  console.log(name, png.length);
}
