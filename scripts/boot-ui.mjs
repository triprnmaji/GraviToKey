const USE_COLOR = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

const c = {
  reset: USE_COLOR ? "\x1b[0m" : "",
  bold: USE_COLOR ? "\x1b[1m" : "",
  sunny: USE_COLOR ? "\x1b[38;2;255;202;58m" : "",
  cobalt: USE_COLOR ? "\x1b[38;2;77;124;254m" : "",
  mint: USE_COLOR ? "\x1b[38;2;46;196;146m" : "",
  peach: USE_COLOR ? "\x1b[38;2;255;159;67m" : "",
  coral: USE_COLOR ? "\x1b[38;2;255;107;107m" : "",
  lavender: USE_COLOR ? "\x1b[38;2;155;114;255m" : "",
  ink: USE_COLOR ? "\x1b[38;2;248;244;234m" : "",
  muted: USE_COLOR ? "\x1b[38;2;168;164;186m" : "",
};

const [, , mode = "banner", a = "", b = "", ...rest] = process.argv;
const text = rest.join(" ");

if (mode === "banner") {
  console.log(
    [
      "",
      `          ${c.coral}●${c.reset}`,
      `      ${c.sunny}╭───┴───╮${c.reset}     ${c.bold}${c.ink}GraviToKey${c.reset} ${c.lavender}[ACP -> API KEY]${c.reset}`,
      `      ${c.sunny}│${c.reset} ${c.cobalt}╭───╮${c.reset} ${c.sunny}│${c.reset}     ${c.muted}Local OAuth & 9router-style Gateway${c.reset}`,
      `      ${c.sunny}│${c.reset} ${c.cobalt}│${c.ink}•◡•${c.cobalt}│${c.reset} ${c.sunny}│${c.reset}     ${c.muted}Node ${process.version} · Zero Runtime Deps${c.reset}`,
      `      ${c.sunny}│${c.reset} ${c.cobalt}╰───╯${c.reset} ${c.sunny}│${c.reset}`,
      `      ${c.sunny}╰──┬─┬──╯${c.reset}`,
      `         ${c.peach}╲▼╱${c.reset}`,
      "",
    ].join("\n"),
  );
} else if (mode === "step") {
  console.log(`  ${c.cobalt}[${a}/${b}]${c.reset} ${c.sunny}◐${c.reset} ${c.ink}${text}${c.reset}`);
} else if (mode === "ok") {
  console.log(`  ${c.cobalt}[${a}/${b}]${c.reset} ${c.mint}✔${c.reset} ${c.ink}${text}${c.reset}`);
} else if (mode === "warn") {
  console.log(`  ${c.sunny}[!]${c.reset} ${c.peach}${[a, b, text].filter(Boolean).join(" ")}${c.reset}`);
} else if (mode === "err") {
  console.log(`  ${c.coral}[✖] ${[a, b, text].filter(Boolean).join(" ")}${c.reset}`);
}
