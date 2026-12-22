import { describe, expect, it } from "vitest";

import { fillPreRenderedEmail } from "./pre-rendered-email";

const UNSUBSCRIBE = { url: "https://console.akash.network/unsubscribe?token=a&b=c" };

describe(fillPreRenderedEmail.name, () => {
  it("puts the unsubscribe link everywhere the document marks it, escaped for an attribute", () => {
    const html = fillPreRenderedEmail('<a href="{{unsubscribeUrl}}">Unsubscribe</a><a href="{{unsubscribeUrl}}">Opt out</a>', { unsubscribe: UNSUBSCRIBE });

    expect(html).toBe(
      '<a href="https://console.akash.network/unsubscribe?token=a&amp;b=c">Unsubscribe</a><a href="https://console.akash.network/unsubscribe?token=a&amp;b=c">Opt out</a>'
    );
  });

  it("puts the postal address where the document marks it, one escaped line per line", () => {
    const html = fillPreRenderedEmail("<p>{{postalAddress}}</p><p>{{postalAddress}}</p>", {
      unsubscribe: UNSUBSCRIBE,
      postalAddress: "Overclock <Labs>\r\n1 Market St\nSan Francisco"
    });

    expect(html).toBe("<p>Overclock &lt;Labs&gt;<br>1 Market St<br>San Francisco</p><p>Overclock &lt;Labs&gt;<br>1 Market St<br>San Francisco</p>");
  });

  it("puts dollar signs in the link and the address as they are", () => {
    const html = fillPreRenderedEmail('<a href="{{unsubscribeUrl}}">x</a><p>{{postalAddress}}</p>', {
      unsubscribe: { url: "https://console.akash.network/unsubscribe?token=$$&x=$&" },
      postalAddress: "1 $$ Plaza $&"
    });

    expect(html).toBe('<a href="https://console.akash.network/unsubscribe?token=$$&amp;x=$&amp;">x</a><p>1 $$ Plaza $&amp;</p>');
  });

  it("leaves the postal address mark empty when no address is configured", () => {
    expect(fillPreRenderedEmail("<p>{{postalAddress}}</p>", { unsubscribe: UNSUBSCRIBE })).toBe("<p></p>");
  });

  it("leaves the rest of the document as it is", () => {
    const document = '<table style="color:#fff"><tr><td><img src="https://example.com/a.png"></td></tr></table>';

    expect(fillPreRenderedEmail(document, { unsubscribe: UNSUBSCRIBE })).toBe(document);
  });
});
