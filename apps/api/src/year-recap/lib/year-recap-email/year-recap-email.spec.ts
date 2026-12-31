import { describe, expect, it } from "vitest";

import type { YearRecapView } from "../year-recap-view/year-recap-view";
import { renderYearRecapEmail, type YearRecapEmailLinks } from "./year-recap-email";

describe(renderYearRecapEmail.name, () => {
  it("renders a complete document titled with the year", () => {
    const html = render();

    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<title>Your 2026 on Akash Console</title>");
    expect(html).toContain("2026 recap</td>");
  });

  it("opens with the greeting and the deployment count", () => {
    const html = render({ greeting: "Hi alex, here's your year.", deployments: "121" });

    expect(html).toContain("Hi alex, here&#39;s your year.");
    expect(html).toMatch(/<h1 class="strong hero-number"[^>]*font-size:112px[^>]*>121<\/h1>/);
  });

  it.each([
    ["1,234", 88],
    ["12,345", 88],
    ["123,456", 64]
  ])("shrinks a count as wide as %s to %spx and leaves its size alone on narrow screens", (deployments, fontSize) => {
    expect(render({ deployments })).toMatch(new RegExp(`<h1 class="strong"[^>]*font-size:${fontSize}px[^>]*>${deployments}</h1>`));
  });

  it("shows the rank and explains it in the footer", () => {
    const html = render({ topPercent: 15 });

    expect(html).toContain(">15%</strong> of Console builders");
    expect(html).toContain("Jan 1 – Nov 30, 2026. Rank compares deployments across all builders active this year.</p>");
  });

  it("leaves the rank and its footnote out when there is none", () => {
    const html = render({ topPercent: undefined });

    expect(html).not.toContain("of Console builders");
    expect(html).not.toContain("Rank compares");
    expect(html).toContain("Jan 1 – Nov 30, 2026.</p>");
  });

  it("draws one bar per month at its height and highlights the busiest", () => {
    const html = render({
      months: [
        { letter: "J", heightPx: 46, isBusiest: false },
        { letter: "F", heightPx: 92, isBusiest: true }
      ],
      busiestMonth: "February, 41 deployments"
    });

    expect(html).toContain('<div class="bar" style="height:46px;line-height:0;font-size:0;background-color:#3f3f3f;');
    expect(html).toContain('<div class="bar-top" style="height:92px;line-height:0;font-size:0;background-color:#ff4141;');
    expect(html).toMatch(/<div class="faint"[^>]*color:#8a8a8a;">J<\/div>/);
    expect(html).toMatch(/<div class="strong"[^>]*color:#f2f2f2;">F<\/div>/);
    expect(html).toContain(">February, 41 deployments</strong>");
  });

  it("lays the stats out in equal columns, with a unit where there is one", () => {
    const html = render({
      stats: [
        { value: "94", unit: "days", label: "Longest-running deployment" },
        { value: "214", label: "Bids from providers" },
        { value: "38", label: "Days you deployed" }
      ]
    });

    expect(html.match(/<td class="stat" valign="top" width="33%"/g)).toHaveLength(3);
    expect(html).toMatch(/font-size:30px[^>]*>94<span[^>]*> days<\/span><\/p>/);
    expect(html).toMatch(/font-size:30px[^>]*>214<\/p>/);
    expect(html).toContain(">Longest-running deployment</p>");
  });

  it("sets the whole row smaller when one stat is wider than six characters, so the labels line up", () => {
    const html = render({
      stats: [
        { value: "Mar 2026", label: "Member since" },
        { value: "152,34", label: "Bids from providers" }
      ]
    });

    expect(html).toMatch(/font-size:26px[^>]*>Mar 2026<\/p>/);
    expect(html).toMatch(/font-size:26px[^>]*>152,34<\/p>/);
  });

  it("keeps the full size when every stat is six characters or fewer", () => {
    const html = render({
      stats: [
        { value: "131", label: "Days you deployed" },
        { value: "152,34", label: "Bids from providers" }
      ]
    });

    expect(html).toMatch(/font-size:30px[^>]*>131<\/p>/);
    expect(html).toMatch(/font-size:30px[^>]*>152,34<\/p>/);
  });

  it("leaves the stats row out when there are none", () => {
    expect(render({ stats: [] })).not.toContain('class="stat"');
  });

  it("shows where it ran beside the gpus, with the most used model highlighted", () => {
    const html = render({
      whereItRan: { providers: "7 providers", countries: "4 countries", countryNames: "United States · Germany" },
      gpus: { models: ["H100", "A100"], gpuHours: "312", maxAtOnce: "4 GPUs" }
    });

    expect(html).toMatch(
      /Where it ran<\/p>\s*<p[^>]*><span[^>]*>7 providers<\/span> in <span[^>]*>4 countries<\/span><\/p><p[^>]*>United States · Germany<\/p>/
    );
    expect(html).toMatch(
      /<span class="chip-top"[^>]*background-color:#f2f2f2;color:#0a0a0a;">H100<\/span><span class="chip"[^>]*background-color:#262626;color:#f2f2f2;">A100<\/span>/
    );
    expect(html).toMatch(/margin-top:6px;"><strong[^>]*>312<\/strong> GPU-hours · up to <strong[^>]*>4 GPUs<\/strong> at once<\/p>/);
    expect(html.match(/class="stack card-gap"/g)).toHaveLength(1);
    expect(html).not.toContain("Biggest deployment");
  });

  it("shows providers alone when the countries are unknown", () => {
    const html = render({ whereItRan: { providers: "2 providers" } });

    expect(html).toMatch(/Where it ran<\/p>\s*<p[^>]*><span[^>]*>2 providers<\/span><\/p>\s*<\/td>/);
  });

  it("shows gpu hours alone when no model is known and only one gpu ran at once", () => {
    const html = render({ gpus: { models: [], gpuHours: "10" } });

    expect(html).toMatch(/Your GPUs<\/p>\s*<p[^>]*margin-top:0;"><strong[^>]*>10<\/strong> GPU-hours<\/p>/);
  });

  it("shows the biggest deployment with its storage", () => {
    const html = render({ gpus: undefined, biggestDeployment: { cpu: "16 vCPU", memory: "64 GB RAM", storage: "500 GB" } });

    expect(html).toMatch(
      /Biggest deployment<\/p>\s*<p[^>]*><span[^>]*>16 vCPU<\/span> · <span[^>]*>64 GB RAM<\/span><\/p><p[^>]*><strong[^>]*>500 GB<\/strong> storage<\/p>/
    );
    expect(html).not.toContain("Your GPUs");
  });

  it("shows the biggest deployment without storage it does not have", () => {
    const html = render({ gpus: undefined, biggestDeployment: { cpu: "1 vCPU", memory: "1 GB RAM" } });

    expect(html).toContain("Biggest deployment");
    expect(html).not.toContain(" storage</p>");
  });

  it("leaves the cards out for a builder who never leased", () => {
    const html = render({ whereItRan: undefined, gpus: undefined, biggestDeployment: undefined });

    expect(html).not.toContain('class="stack card"');
    expect(html).not.toContain('class="stack card-gap"');
  });

  it("closes with the community size and a button to the console", () => {
    const html = render({ builders: "20,845" }, { consoleUrl: "https://console.akash.network/?a=1&b=2" });

    expect(html).toMatch(/You were one of <span[^>]*>20,845<\/span> builders on Akash Console in 2026\./);
    expect(html).toMatch(/<a href="https:\/\/console\.akash\.network\/\?a=1&amp;b=2" class="cta-link"[^>]*>Open Console<\/a>/);
  });

  it("closes a recap with a next step on it and a button to deploy, in place of the community size", () => {
    const html = render(
      { builders: "20,845", nextStep: "Your deployment drew 1 bid from providers. Accept one & it goes live." },
      { newDeploymentUrl: "https://console.akash.network/new-deployment" }
    );

    expect(html).toMatch(/<p class="strong"[^>]*>Your deployment drew 1 bid from providers\. Accept one &amp; it goes live\.<\/p>/);
    expect(html).toMatch(/<a href="https:\/\/console\.akash\.network\/new-deployment" class="cta-link"[^>]*>Deploy now<\/a>/);
    expect(html).not.toContain("You were one of");
    expect(html).not.toContain("Open Console");
  });

  it("thanks the builder when the community size is unknown", () => {
    const html = render({ builders: undefined });

    expect(html).toContain("Thanks for building on Akash Console in 2026.");
    expect(html).not.toContain("You were one of");
  });

  it("links email preferences and unsubscribe and leaves room for the postal address", () => {
    const html = render(
      {},
      { preferencesUrl: "https://console.akash.network/user/settings", unsubscribeUrl: "{{unsubscribeUrl}}", postalAddressHtml: "{{postalAddress}}" }
    );

    expect(html).toMatch(
      /Overclock Labs · <a href="https:\/\/console\.akash\.network\/user\/settings"[^>]*>Email preferences<\/a> · <a href="{{unsubscribeUrl}}"[^>]*>Unsubscribe<\/a>/
    );
    expect(html).toMatch(/<p class="faint"[^>]*>{{postalAddress}}<\/p>/);
  });

  it("previews the inbox line with the count and rank", () => {
    expect(render({ deployments: "121", topPercent: 15 })).toContain(
      'mso-hide:all;">121 deployments in 2026, top 15% of Console builders. Here&#39;s your year on Akash Console.</div>'
    );
  });

  it("previews a single deployment without a rank in the singular", () => {
    expect(render({ deployments: "1", topPercent: undefined })).toContain('mso-hide:all;">1 deployment in 2026. Here&#39;s your year on Akash Console.</div>');
  });

  it("escapes text that comes from the chain or the account", () => {
    const html = render({
      greeting: "Hi <b>x</b>, here's your year.",
      whereItRan: { providers: "1 provider", countries: "1 country", countryNames: "<script>" },
      gpus: { models: ["<i>"], gpuHours: "1" }
    });

    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<i>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("carries the light and narrow-screen overrides", () => {
    const html = render();

    expect(html).toContain("@media (prefers-color-scheme: light)");
    expect(html).toContain("@media (max-width: 520px)");
  });

  function render(view: Partial<YearRecapView> = {}, links: Partial<YearRecapEmailLinks> = {}) {
    return renderYearRecapEmail(
      {
        year: 2026,
        windowLabel: "Jan 1 – Nov 30, 2026",
        greeting: "Hi alex, here's your year.",
        deployments: "121",
        topPercent: 15,
        months: [{ letter: "J", heightPx: 92, isBusiest: true }],
        busiestMonth: "January, 121 deployments",
        stats: [{ value: "38", label: "Days you deployed" }],
        whereItRan: { providers: "7 providers", countries: "4 countries", countryNames: "United States" },
        gpus: { models: ["H100"], gpuHours: "312", maxAtOnce: "4 GPUs" },
        builders: "20,845",
        ...view
      },
      {
        consoleUrl: "https://console.akash.network",
        newDeploymentUrl: "https://console.akash.network/new-deployment",
        preferencesUrl: "https://console.akash.network/user/settings",
        unsubscribeUrl: "#",
        postalAddressHtml: "",
        ...links
      }
    );
  }
});
