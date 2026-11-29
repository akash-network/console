import { getRegistrableDomain, isWithinDomain } from "@src/workload-abuse/lib/email-domain/email-domain";

/** Hosts mail for unrelated owners at scale, so sharing one with a blocked domain says nothing about a sign-up; the blocked share guards the providers missing here. */
const MAINSTREAM_MAIL_PROVIDER_DOMAINS: readonly string[] = [
  "google.com",
  "googlemail.com",
  "outlook.com",
  "office365.com",
  "hotmail.com",
  "yahoodns.net",
  "icloud.com",
  "me.com",
  "zoho.com",
  "zoho.eu",
  "zoho.in",
  "zohomail.com",
  "protonmail.ch",
  "proton.me",
  "messagingengine.com",
  "fastmail.com",
  "cloudflare.net",
  "improvmx.com",
  "forwardemail.net",
  "mailgun.org",
  "sendgrid.net",
  "amazonaws.com",
  "pphosted.com",
  "ppe-hosted.com",
  "mimecast.com",
  "barracudanetworks.com",
  "secureserver.net",
  "ovh.net",
  "ionos.com",
  "ionos.de",
  "kundenserver.de",
  "gandi.net",
  "registrar-servers.com",
  "privateemail.com",
  "titan.email",
  "hostinger.com",
  "emailsrvr.com",
  "hostedemail.com",
  "mailbox.org",
  "migadu.com",
  "one.com",
  "yandex.net",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "mxhichina.com",
  "aliyun.com",
  "naver.com",
  "daum.net",
  "tutanota.de",
  "posteo.de",
  "gmx.net",
  "web.de",
  "mailchannels.net"
];

/** The registrable domains of the mail hosts a domain hands its mail to, leaving out its own hosts and the mainstream providers. */
export function findThirdPartyMailProviders(domain: string, mxHosts: string[]): string[] {
  const ownDomain = getRegistrableDomain(domain) ?? domain;
  const providers = mxHosts
    .filter(host => !isWithinDomain(host, ownDomain))
    .map(host => getRegistrableDomain(host))
    .filter((provider): provider is string => !!provider && !isMainstreamMailProvider(provider));

  return [...new Set(providers)];
}

function isMainstreamMailProvider(provider: string): boolean {
  return MAINSTREAM_MAIL_PROVIDER_DOMAINS.some(mainstream => isWithinDomain(provider, mainstream));
}
