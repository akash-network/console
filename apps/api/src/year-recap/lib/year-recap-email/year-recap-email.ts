import escape from "lodash/escape";

import type { YearRecapStat, YearRecapView } from "../year-recap-view/year-recap-view";

export interface YearRecapEmailLinks {
  consoleUrl: string;
  newDeploymentUrl: string;
  preferencesUrl: string;
  unsubscribeUrl: string;
  /** Already HTML, since the notifications service is what knows the address and fills it in. */
  postalAddressHtml: string;
}

/** The mid-grey wordmark reads on both the dark and the light card. */
const LOGO_URL = "https://console-cdn.akash.network/akashconsole.png";
const FONTS_URL =
  "https://fonts.googleapis.com/css2?family=Geist:wght@500;600;700;800&family=Geist+Mono:wght@400;500&family=Inter:wght@400;500;600&display=swap";

const SANS = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const DISPLAY = `Geist,${SANS}`;
const MONO = "'Geist Mono','SF Mono',Menlo,Consolas,monospace";

const EYEBROW = `font-family:${MONO};letter-spacing:0.08em;text-transform:uppercase;color:#a3a3a3;`;
const SECTION_GAP = "padding-top:28px;";
const CHART_HEIGHT_PX = 112;

/** Wide numbers shrink so the chart beside them keeps its room. */
function heroFontSize(deployments: string): number {
  if (deployments.length <= 4) return 112;
  if (deployments.length <= 6) return 88;

  return 64;
}

function renderChart(view: YearRecapView): string {
  const bars = view.months
    .map(
      ({ letter, heightPx, isBusiest }) => `<td valign="bottom" align="center" style="padding:0 2px;">
                  <div class="${isBusiest ? "bar-top" : "bar"}" style="height:${heightPx}px;line-height:0;font-size:0;background-color:${isBusiest ? "#ff4141" : "#3f3f3f"};border-radius:2px 2px 0 0;">&nbsp;</div>
                  <div class="${isBusiest ? "strong" : "faint"}" style="padding-top:6px;font-family:${MONO};font-size:10px;line-height:1;color:${isBusiest ? "#f2f2f2" : "#8a8a8a"};">${letter}</div>
                </td>`
    )
    .join("\n                ");

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;height:${CHART_HEIGHT_PX}px;"><tr>
                ${bars}
              </tr></table>
              <p class="muted" style="margin:10px 0 0;font-size:13px;line-height:1.4;color:#a3a3a3;">Busiest month: <strong class="strong" style="color:#f2f2f2;font-weight:600;">${escape(view.busiestMonth)}</strong></p>`;
}

function renderHero(view: YearRecapView): string {
  const fontSize = heroFontSize(view.deployments);
  const rank = view.topPercent
    ? `<p class="soft" style="margin:10px 0 0;font-size:15px;line-height:1.4;color:#d4d4d4;">Top <strong class="accent" style="color:#ff4141;font-weight:600;">${view.topPercent}%</strong> of Console builders</p>`
    : "";

  return `<p class="muted" style="margin:0 0 18px;font-size:14px;line-height:1.4;color:#a3a3a3;">${escape(view.greeting)}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td class="stack hero-number-cell" valign="bottom" style="padding-right:32px;white-space:nowrap;">
              <p class="muted" style="margin:0 0 6px;font-size:12px;line-height:1.2;${EYEBROW}">Your deployments</p>
              <h1 class="strong${fontSize === 112 ? " hero-number" : ""}" style="margin:0;font-family:${DISPLAY};font-weight:800;font-size:${fontSize}px;line-height:0.9;letter-spacing:-0.05em;color:#f2f2f2;">${escape(view.deployments)}</h1>
              ${rank}
            </td>
            <td class="stack hero-chart-cell" valign="bottom" width="100%">
              ${renderChart(view)}
            </td>
          </tr></table>`;
}

function renderStat({ value, unit, label }: YearRecapStat, width: number, fontSize: number): string {
  const unitHtml = unit ? `<span class="muted" style="font-size:14px;font-weight:500;letter-spacing:0;color:#a3a3a3;"> ${escape(unit)}</span>` : "";

  return `<td class="stat" valign="top" width="${width}%" style="padding-right:12px;">
              <p class="strong" style="margin:0;font-family:${DISPLAY};font-weight:700;font-size:${fontSize}px;line-height:1;letter-spacing:-0.03em;color:#f2f2f2;white-space:nowrap;">${escape(value)}${unitHtml}</p>
              <p class="muted" style="margin:4px 0 0;font-size:12px;line-height:1.35;color:#a3a3a3;">${escape(label)}</p>
            </td>`;
}

function renderStats(stats: YearRecapStat[]): string {
  if (stats.length === 0) return "";

  const width = Math.floor(100 / stats.length);
  const fontSize = stats.some(stat => stat.value.length > 6) ? 26 : 30;

  return `<tr><td style="${SECTION_GAP}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="rule" style="border-top:1px solid #262626;border-bottom:1px solid #262626;"><tr><td class="stats-pad" style="padding:20px 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            ${stats.map(stat => renderStat(stat, width, fontSize)).join("\n            ")}
            </tr></table>
          </td></tr></table>
        </td></tr>`;
}

function renderCard(eyebrow: string, body: string): string {
  return `<td class="stack card" valign="top" style="padding:20px;background-color:#141414;border:1px solid #262626;border-radius:12px;">
              <p class="muted" style="margin:0 0 12px;font-size:11px;line-height:1.2;${EYEBROW}">${eyebrow}</p>
              ${body}
            </td>`;
}

const CARD_HEADLINE = `margin:0;font-family:${DISPLAY};font-weight:600;font-size:19px;line-height:1.3;letter-spacing:-0.01em;color:#f2f2f2;`;
const CARD_DETAIL = "margin:12px 0 0;font-size:13px;line-height:1.5;color:#a3a3a3;";

function accent(text: string): string {
  return `<span class="accent" style="color:#ff4141;white-space:nowrap;">${escape(text)}</span>`;
}

function strong(text: string): string {
  return `<strong class="strong" style="color:#f2f2f2;font-weight:600;">${escape(text)}</strong>`;
}

function renderWhereItRan({ providers, countries, countryNames }: NonNullable<YearRecapView["whereItRan"]>): string {
  const headline = countries ? `${accent(providers)} in ${accent(countries)}` : accent(providers);
  const names = countryNames ? `<p class="muted" style="${CARD_DETAIL}">${escape(countryNames)}</p>` : "";

  return renderCard("Where it ran", `<p class="strong" style="${CARD_HEADLINE}">${headline}</p>${names}`);
}

function renderGpus({ models, gpuHours, maxAtOnce }: NonNullable<YearRecapView["gpus"]>): string {
  const chips = models
    .map((model, index) => {
      const isTop = index === 0;

      return `<span class="${isTop ? "chip-top" : "chip"}" style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;font-family:${MONO};font-size:13px;font-weight:500;line-height:1.4;border-radius:6px;background-color:${isTop ? "#f2f2f2" : "#262626"};color:${isTop ? "#0a0a0a" : "#f2f2f2"};">${escape(model)}</span>`;
    })
    .join("");
  const atOnce = maxAtOnce ? ` · up to ${strong(maxAtOnce)} at once` : "";

  return renderCard(
    "Your GPUs",
    `${chips ? `<div>${chips}</div>` : ""}<p class="muted" style="${CARD_DETAIL}${chips ? "margin-top:6px;" : "margin-top:0;"}">${strong(gpuHours)} GPU-hours${atOnce}</p>`
  );
}

function renderBiggestDeployment({ cpu, memory, storage }: NonNullable<YearRecapView["biggestDeployment"]>): string {
  const nowrap = (text: string) => `<span style="white-space:nowrap;">${escape(text)}</span>`;
  const storageHtml = storage ? `<p class="muted" style="${CARD_DETAIL}">${strong(storage)} storage</p>` : "";

  return renderCard("Biggest deployment", `<p class="strong" style="${CARD_HEADLINE}">${nowrap(cpu)} · ${nowrap(memory)}</p>${storageHtml}`);
}

function renderCards(view: YearRecapView): string {
  const cards = [
    view.whereItRan && renderWhereItRan(view.whereItRan),
    view.gpus && renderGpus(view.gpus),
    view.biggestDeployment && renderBiggestDeployment(view.biggestDeployment)
  ].filter(card => !!card);

  if (cards.length === 0) return "";

  return `<tr><td style="${SECTION_GAP}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;table-layout:fixed;"><tr>
            ${cards.join(`\n            <td class="stack card-gap" width="16" style="font-size:0;line-height:0;">&nbsp;</td>\n            `)}
          </tr></table>
        </td></tr>`;
}

function closingOf(view: YearRecapView, links: YearRecapEmailLinks): { line: string; label: string; url: string } {
  if (view.nextStep) return { line: escape(view.nextStep), label: "Deploy now", url: links.newDeploymentUrl };

  const line = view.builders
    ? `You were one of <span class="accent" style="color:#ff4141;">${escape(view.builders)}</span> builders on Akash Console in ${view.year}.`
    : `Thanks for building on Akash Console in ${view.year}.`;

  return { line, label: "Open Console", url: links.consoleUrl };
}

function renderClosing(view: YearRecapView, links: YearRecapEmailLinks): string {
  const { line, label, url } = closingOf(view, links);

  return `<tr><td style="${SECTION_GAP}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td class="stack" valign="middle" style="padding-right:24px;">
              <p class="strong" style="margin:0;font-family:${DISPLAY};font-weight:600;font-size:18px;line-height:1.35;letter-spacing:-0.01em;color:#f2f2f2;">${line}</p>
            </td>
            <td class="stack cta-cell" valign="middle" align="right">
              <table role="presentation" cellpadding="0" cellspacing="0" class="cta-wrap"><tr><td class="cta" style="background-color:#f2f2f2;border-radius:8px;mso-padding-alt:12px 18px;">
                <a href="${escape(url)}" class="cta-link" style="display:inline-block;padding:12px 18px;font-size:14px;font-weight:600;line-height:1.2;color:#0a0a0a;text-decoration:none;white-space:nowrap;">${label}</a>
              </td></tr></table>
            </td>
          </tr></table>
        </td></tr>`;
}

function renderFooter(view: YearRecapView, links: YearRecapEmailLinks): string {
  const text = "margin:0;font-size:11px;line-height:1.5;color:#8a8a8a;";
  const link = (label: string, url: string) => `<a href="${escape(url)}" class="faint" style="color:#8a8a8a;text-decoration:underline;">${label}</a>`;
  const rankNote = view.topPercent ? " Rank compares deployments across all builders active this year." : "";

  return `<tr><td style="${SECTION_GAP}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="rule" style="border-top:1px solid #262626;"><tr><td style="padding-top:16px;">
            <p class="faint" style="${text}">Your activity on Akash Console, ${escape(view.windowLabel)}.${rankNote}</p>
            <p class="faint" style="${text}margin-top:6px;">Overclock Labs · ${link("Email preferences", links.preferencesUrl)} · ${link("Unsubscribe", links.unsubscribeUrl)}</p>
            <p class="faint" style="${text}margin-top:6px;">${links.postalAddressHtml}</p>
          </td></tr></table>
        </td></tr>`;
}

/** Laid out with tables and inline styles because mail clients drop flex and grid; the classes only carry the light and narrow-screen overrides. */
export function renderYearRecapEmail(view: YearRecapView, links: YearRecapEmailLinks): string {
  const title = `Your ${view.year} on Akash Console`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="dark light" />
  <meta name="supported-color-schemes" content="dark light" />
  <title>${title}</title>
  <link href="${FONTS_URL}" rel="stylesheet" />
  <style>
    body { margin: 0; padding: 0; background-color: #000000; }
    @media (max-width: 520px) {
      .pad { padding: 24px 20px 28px !important; }
      .stack { display: block !important; width: auto !important; padding-right: 0 !important; text-align: left !important; }
      .hero-number { font-size: 96px !important; }
      .hero-chart-cell { padding-top: 24px !important; }
      .stats-pad { padding: 8px 0 20px !important; }
      .stat { display: inline-block !important; width: 49% !important; padding: 12px 0 0 !important; box-sizing: border-box; }
      .card { padding: 18px !important; }
      .card-gap { height: 12px !important; }
      .cta-cell { padding-top: 16px !important; }
      .cta-wrap { width: 100% !important; }
      .cta-link { display: block !important; text-align: center !important; padding: 14px 18px !important; font-size: 15px !important; }
    }
    @media (prefers-color-scheme: light) {
      body, .outer { background-color: #f5f5f5 !important; }
      .sheet { background-color: #ffffff !important; }
      .strong { color: #0a0a0a !important; }
      .soft { color: #404040 !important; }
      .muted, .faint { color: #737373 !important; }
      .accent { color: #dc2626 !important; }
      .bar { background-color: #d4d4d4 !important; }
      .rule { border-color: #e5e5e5 !important; }
      .card { background-color: #fafafa !important; border-color: #e5e5e5 !important; }
      .chip-top { background-color: #0a0a0a !important; color: #ffffff !important; }
      .chip { background-color: #f5f5f5 !important; color: #0a0a0a !important; }
      .cta { background-color: #0a0a0a !important; }
      .cta-link { color: #ffffff !important; }
    }
  </style>
</head>
<body class="outer" style="margin:0;padding:0;background-color:#000000;font-family:${SANS};">
  <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escape(previewLineOf(view))}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="outer" style="background-color:#000000;">
    <tr><td align="center">
      <table role="presentation" width="640" cellpadding="0" cellspacing="0" class="sheet" style="max-width:640px;width:100%;background-color:#0a0a0a;">
        <tr><td class="pad" style="padding:32px 40px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td valign="middle"><img src="${LOGO_URL}" alt="Akash Console" width="173" height="19" style="display:block;border:0;" /></td>
            <td valign="middle" align="right" class="muted" style="font-size:12px;line-height:1.2;${EYEBROW}">${view.year} recap</td>
          </tr></table>
        </td></tr>
        <tr><td style="${SECTION_GAP}">
          ${renderHero(view)}
        </td></tr>
        ${renderStats(view.stats)}
        ${renderCards(view)}
        ${renderClosing(view, links)}
        ${renderFooter(view, links)}
      </table>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function previewLineOf(view: YearRecapView): string {
  const deployments = `${view.deployments} deployment${view.deployments === "1" ? "" : "s"}`;
  const rank = view.topPercent ? `, top ${view.topPercent}% of Console builders` : "";

  return `${deployments} in ${view.year}${rank}. Here's your year on Akash Console.`;
}
