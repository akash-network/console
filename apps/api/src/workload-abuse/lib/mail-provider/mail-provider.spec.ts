import { describe, expect, it } from "vitest";

import { findThirdPartyMailProviders } from "./mail-provider";

describe(findThirdPartyMailProviders.name, () => {
  it("names the registrable domain of a third-party mail host", () => {
    expect(findThirdPartyMailProviders("vibe-hub.de5.net", ["chuhaixinagmu.dispoemail.org"])).toEqual(["dispoemail.org"]);
  });

  it("names each provider once however many of its hosts the domain lists", () => {
    expect(findThirdPartyMailProviders("farm.help", ["mx1.dispoemail.org", "mx2.dispoemail.org", "mx.tempbox.net"])).toEqual([
      "dispoemail.org",
      "tempbox.net"
    ]);
  });

  it("leaves out the domain's own mail hosts, including those under its parent", () => {
    expect(findThirdPartyMailProviders("inbox.startup.dev", ["mail.startup.dev", "inbox.startup.dev"])).toEqual([]);
  });

  it("leaves out a mail host without a registrable domain", () => {
    expect(findThirdPartyMailProviders("farm.help", ["localhost"])).toEqual([]);
  });

  it.each([
    "aspmx.l.google.com",
    "alt1.gmail-smtp-in.l.googlemail.com",
    "startup-dev.mail.protection.outlook.com",
    "mx.office365.com",
    "mx1.hotmail.com",
    "mta5.am0.yahoodns.net",
    "mx01.mail.icloud.com",
    "mx01.me.com",
    "mx.zoho.com",
    "mx.zoho.eu",
    "mx.zoho.in",
    "mx.zohomail.com",
    "mail.protonmail.ch",
    "mx.proton.me",
    "in1-smtp.messagingengine.com",
    "mx.fastmail.com",
    "route1.mx.cloudflare.net",
    "mx1.improvmx.com",
    "mx1.forwardemail.net",
    "mxa.mailgun.org",
    "mx.sendgrid.net",
    "inbound-smtp.us-east-1.amazonaws.com",
    "mx0a-001.pphosted.com",
    "mx1.ppe-hosted.com",
    "us-smtp-inbound-1.mimecast.com",
    "d123.ess.barracudanetworks.com",
    "mx1.secureserver.net",
    "mx1.mail.ovh.net",
    "mx00.ionos.com",
    "mx00.ionos.de",
    "mx00.kundenserver.de",
    "spool.mail.gandi.net",
    "eforward1.registrar-servers.com",
    "mx1.privateemail.com",
    "mx1.titan.email",
    "mx1.hostinger.com",
    "mx1.emailsrvr.com",
    "mx.hover.com.cust.hostedemail.com",
    "mxext1.mailbox.org",
    "aspmx1.migadu.com",
    "mx1.pub.mailpod1-cph3.one.com",
    "mx.yandex.net",
    "mx.yandex.ru",
    "mxs.mail.ru",
    "mx1.qq.com",
    "mx.163.com",
    "mx1.mxhichina.com",
    "mx1.aliyun.com",
    "mx1.naver.com",
    "mx1.daum.net",
    "mail.tutanota.de",
    "mx01.posteo.de",
    "mx00.gmx.net",
    "mx-ha03.web.de",
    "mx.mailchannels.net"
  ])("leaves out the mainstream mail host %s", host => {
    expect(findThirdPartyMailProviders("startup.dev", [host])).toEqual([]);
  });
});
