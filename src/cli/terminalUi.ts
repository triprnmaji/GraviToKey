const USE_COLOR = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

const c = {
  reset: USE_COLOR ? "\x1b[0m" : "",
  bold: USE_COLOR ? "\x1b[1m" : "",
  dim: USE_COLOR ? "\x1b[2m" : "",
  sunny: USE_COLOR ? "\x1b[38;2;255;202;58m" : "",
  cobalt: USE_COLOR ? "\x1b[38;2;77;124;254m" : "",
  mint: USE_COLOR ? "\x1b[38;2;46;196;146m" : "",
  peach: USE_COLOR ? "\x1b[38;2;255;159;67m" : "",
  coral: USE_COLOR ? "\x1b[38;2;255;107;107m" : "",
  lavender: USE_COLOR ? "\x1b[38;2;155;114;255m" : "",
  ink: USE_COLOR ? "\x1b[38;2;248;244;234m" : "",
  muted: USE_COLOR ? "\x1b[38;2;168;164;186m" : "",
};

const BOX_WIDTH = 58;

function padVisible(text: string, width: number): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  const gap = Math.max(0, width - plain.length);
  return `${text}${" ".repeat(gap)}`;
}

function boxLine(content: string): string {
  return `  ${c.lavender}│${c.reset}  ${padVisible(content, BOX_WIDTH - 4)}  ${c.lavender}│${c.reset}`;
}

export function printCartoonBanner(): void {
  const lines = [
    "",
    `          ${c.coral}●${c.reset}`,
    `      ${c.sunny}╭───┴───╮${c.reset}     ${c.bold}${c.ink}GraviToKey${c.reset} ${c.lavender}[ACP -> API KEY]${c.reset}`,
    `      ${c.sunny}│${c.reset} ${c.cobalt}╭───╮${c.reset} ${c.sunny}│${c.reset}     ${c.muted}Local OAuth & 9router-style Gateway${c.reset}`,
    `      ${c.sunny}│${c.reset} ${c.cobalt}│${c.ink}•◡•${c.cobalt}│${c.reset} ${c.sunny}│${c.reset}     ${c.muted}Node ${process.version} · Zero Runtime Deps${c.reset}`,
    `      ${c.sunny}│${c.reset} ${c.cobalt}╰───╯${c.reset} ${c.sunny}│${c.reset}`,
    `      ${c.sunny}╰──┬─┬──╯${c.reset}`,
    `         ${c.peach}╲▼╱${c.reset}`,
    "",
  ];
  console.log(lines.join("\n"));
}

export function printGatewayCard(info: {
  url: string;
  openAiBaseUrl: string;
  anthropicBaseUrl: string;
  keyPreview?: string;
}): void {
  const top = `  ${c.lavender}╭${"─".repeat(BOX_WIDTH)}╮${c.reset}`;
  const mid = `  ${c.lavender}├${"─".repeat(BOX_WIDTH)}┤${c.reset}`;
  const bot = `  ${c.lavender}╰${"─".repeat(BOX_WIDTH)}╯${c.reset}`;

  const rows = [
    top,
    boxLine(`${c.mint}●${c.reset} ${c.bold}${c.ink}GATEWAY ONLINE${c.reset}   ${c.sunny}${info.url}${c.reset}`),
    mid,
    boxLine(`${c.muted}OpenAI Base URL   ${c.reset} ${c.cobalt}${info.openAiBaseUrl}${c.reset}`),
    boxLine(`${c.muted}Anthropic URL     ${c.reset} ${c.cobalt}${info.anthropicBaseUrl}${c.reset}`),
    ...(info.keyPreview
      ? [boxLine(`${c.muted}Active API Key    ${c.reset} ${c.sunny}${info.keyPreview}${c.reset}`)]
      : []),
    boxLine(`${c.muted}Ctrl+C            ${c.reset} ${c.muted}Stop server cleanly${c.reset}`),
    bot,
    "",
  ];
  console.log(rows.join("\n"));
}

export function logTag(
  tag: "ACP" | "AUTH" | "API" | "WARN",
  tone: "mint" | "sunny" | "cobalt" | "coral" | "muted",
  message: string,
): void {
  const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
  const color = c[tone];
  console.log(`  ${c.dim}${time}${c.reset}  ${color}[${tag}]${c.reset} ${message}`);
}
