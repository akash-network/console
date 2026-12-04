import React from "react";
import Link from "next/link";

import Layout from "@src/components/layout/Layout";
import { CustomNextSeo } from "@src/components/shared/CustomNextSeo";
import { Title } from "@src/components/shared/Title";
import { definePublicPage } from "@src/lib/pages/definePublicPage";
import { domainName, UrlService } from "@src/utils/urlUtils";

export function TermsOfService() {
  return (
    <Layout>
      <CustomNextSeo title="Terms of service" url={`${domainName}${UrlService.termsOfService()}`} description="Akash Console terms of service." />

      <div className="mx-auto max-w-4xl p-8 leading-relaxed">
        <Title>Akash Console Terms of Service</Title>
        <p className="mb-8 italic">Last updated: December 1, 2026</p>
        <p className="mb-4">
          These Akash Console Terms of Service (these &quot;Terms&quot; or this &quot;Agreement&quot;) are a contract between you and Overclock Labs, Inc.
          (&quot;Overclock Labs,&quot; &quot;we,&quot; &quot;our,&quot; or &quot;us&quot;) and govern your access to and use of the website located at
          https://akash.network (the &quot;Website&quot;) and the application interface located at https://console.akash.network/ and all related components
          (the &quot;Platform&quot;), services provided by Overclock Labs described below, and such other services, software, applications, features, or
          products provided by Overclock Labs from time to time (together with the Platform, the &quot;Services&quot;).
        </p>
        <p className="mb-4">
          By accessing or using any portion of the Services, or, if earlier, by clicking on an &quot;I Agree&quot; button or a check box presented with these
          Terms, you agree to comply with and be bound by these Terms and any materials expressly incorporated herein. If you do not agree, you are not
          authorized to access or use any of the Services and may not use the Services.
        </p>
        <p className="mb-4 font-bold">
          THESE TERMS INCLUDE A WAIVER OF ANY RIGHT TO PARTICIPATE IN A CLASS ACTION, AS WELL AS A MANDATORY ARBITRATION CLAUSE THAT GOVERNS RESOLUTION OF
          CERTAIN DISPUTES AND WAIVES YOUR RIGHT TO SUE IN COURT OR HAVE A TRIAL BY JURY. PLEASE READ SECTION 21 CAREFULLY.
        </p>
        <p className="mb-4 font-bold">Important Definitions: As used throughout this Agreement, the following terms have the following meanings.</p>
        <ul className="mb-4 list-disc pl-8">
          <li className="mb-2">
            <strong>&quot;Compute Credits&quot; or &quot;Credits&quot;</strong> means the non-transferable, U.S. Dollar-denominated units of prepaid credit that
            you purchase and that are redeemable solely to pay Providers for Resources through the Platform, as further described in Section 16.
          </li>
          <li className="mb-2">
            <strong>&quot;Digital Asset&quot;</strong> means any cryptographic digital representation of value that functions as a medium of exchange, unit of
            account, or store of value compatible with a blockchain protocol of a computer network.
          </li>
          <li className="mb-2">
            <strong>&quot;Member&quot;</strong> means an individual user who has joined an Organization, in the role assigned to that user within the
            Organization, including the roles of owner (&quot;Owner&quot;), admin, member, viewer, and billing.
          </li>
          <li className="mb-2">
            <strong>&quot;Organization&quot;</strong> means a workspace on the Platform, which may be shown on the Platform as a &quot;team,&quot; through which
            one or more Members access the Services and share a Compute Credit balance, Payment Cards, deployments, Projects, and API keys. Each user also has a
            personal Organization (a &quot;Personal Account&quot;) that is used only by that user.
          </li>
          <li className="mb-2">
            <strong>&quot;Project&quot;</strong> means a grouping of deployments and related resources within an Organization, to which access may be granted to
            some or all Members.
          </li>
          <li className="mb-2">
            <strong>&quot;Person&quot;</strong> means, without limitation, any natural person, individual, association, partnership, corporation, company, or
            other form of organization, group, or entity.
          </li>
          <li className="mb-2">
            <strong>&quot;Prohibited Jurisdiction&quot;</strong> means any jurisdiction where use of the Services would be illegal or violate applicable law.
          </li>
          <li className="mb-2">
            <strong>&quot;Sanctions Law&quot;</strong> means, without limitation, any export restriction, end-user restriction, antiterrorism law, anti-money
            laundering law, economic sanction, financial sanction, and trade embargo imposed, administered, or enforced by the U.S. including the U.S.
            Department of Treasury&apos;s Office of Foreign Asset Control Designated Nationals and Blocked Persons (&quot;SDN&quot;) List, U.S. Department of
            State, and U.S. Department of Commerce, the United Nations Security Council, the European Union, the United Kingdom, or any other applicable
            national, regional, provincial, state, municipal, or local law or regulation (each as amended from time to time).
          </li>
          <li className="mb-2">
            <strong>&quot;Sanctioned Person&quot;</strong> means, without limitation, any Person that is subject to any Sanctions Law, or directly or indirectly
            owned fifty percent or more by any Person or group of Persons in the aggregate, subject to any Sanctions Law.
          </li>
          <li className="mb-2">
            <strong>&quot;Sanctioned Jurisdiction&quot;</strong> means, without limitation, any jurisdiction comprehensively sanctioned or embargoed by the
            United States, the United Nations, the European Union, or the United Kingdom, as such sanctions and embargoes are in effect from time to time. The
            jurisdictions in which the Services are unavailable may change without notice as sanctions are imposed or lifted, and we may restrict access from
            any such jurisdiction.
          </li>
        </ul>
        <h2 className="mb-2 text-xl">1. The Services</h2>
        <h3 className="mb-2 text-lg">1.1 The Platform</h3>
        <p className="mb-4">
          The Platform publishes information about computing infrastructure resources, such as access to virtual machines, Kubernetes clusters, GPU/TPU
          instances, memory, storage, and other compute resources (&quot;Resources&quot;) provided by third-party providers, which may or may not include
          Overclock Labs (&quot;Providers&quot;), and made available through the Protocol (as defined below). Subject to these Terms, users may access and use
          the Platform to lease Resources from Providers (such users, &quot;Tenants&quot;). Tenants may use the Platform to publish a request for Resources. A
          Provider that desires to fulfill the Tenant&apos;s request may submit a bid to fulfill such request on the Platform. After some time, the requesting
          Tenant may select which, if any, Provider bid that satisfies the Tenant&apos;s request. Any terms and provisions about or in connection with the
          Resources, including without limitation, technical support, are between the Tenant and the Provider. Overclock Labs will not be responsible or liable
          for any Resources, including without limitation, technical support, security updates, or patches. Where Overclock Labs is the Provider, the Resources
          it provides are governed by these Terms rather than by separate terms between you and a Provider. Those Resources are provided on an &quot;as is&quot;
          and &quot;as available&quot; basis, and Sections 18 and 20 apply to them.
        </p>
        <h3 className="mb-2 text-lg">1.2 The Protocol</h3>
        <p className="mb-4">
          The Platform provides a web-based means to access the Akash network software protocol that runs on the Akash blockchain, a public blockchain network
          hosted by a network of unaffiliated third-party node operators whose nodes host the Akash blockchain&apos;s distributed ledger and validate and
          facilitate Digital Asset transactions performed thereon (the &quot;Protocol&quot;). The Platform is distinct from the Protocol. The Platform is one
          but not the exclusive means of accessing the Protocol. The Protocol itself is composed of open-source or source-available self-executing smart
          contracts and hosted by a network of unaffiliated third-party node operators whose nodes run the Protocol&apos;s software and host the Akash
          blockchain network. You acknowledge and agree that Overclock Labs does not control the Protocol. When you use the managed Akash Console, you do not
          hold, send, or receive any Digital Asset; Overclock Labs submits the onchain transactions needed to create, maintain, and pay for your deployments on
          your behalf. You further understand and agree that we do not operate, own, or control the Protocol&apos;s staking mechanism or governance mechanism.
        </p>
        <h3 className="mb-2 text-lg">1.3 Scope; Compute Credits</h3>
        <p className="mb-4">
          These Terms govern the managed Akash Console experience, in which you pay with a debit or credit card through our payment processor, Stripe, and
          receive Compute Credits to use on the Platform. If you instead access Akash on a permissionless basis, through the Akash Console Air hosted interface
          or a self-hosted copy, and pay per block onchain using your own digital asset wallet, that use is &quot;Akash Console Air&quot; and is governed by the
          separate Akash Console Air Terms of Service, not by this Agreement. Akash Console Air does not use Compute Credits, and the credit and refund terms in
          this Agreement do not apply to it.
        </p>
        <p className="mb-4">
          Access to Resources through the managed Akash Console is paid for using prepaid Compute Credits. Your account balance represents Compute Credits,
          denominated in U.S. Dollars, that you purchase in advance and that are consumed as you use Resources. Credits are deducted from your balance in real
          time based on your active deployments, including the compute, storage, and other Resources you lease from Providers. When you pay with a debit or
          credit card through Stripe, your payment is added to your account as Compute Credits. Compute Credits are non-transferable, have no cash value, and
          are redeemable solely to pay Providers for Resources through the Platform. Compute Credits may be forfeited or refunded on the termination or closure
          of your account, as described in Section 9.5. Once Compute Credits have been added to your account, they are non-refundable, except as set forth in
          Section 16.3.
        </p>
        <h2 className="mb-2 text-xl">2. Using the Services</h2>
        <h3 className="mb-2 text-lg">2.1 Eligibility</h3>
        <p className="mb-4">
          In connection with your access and use of the Services, you represent and warrant that you are at least 18 years old and capable of forming a binding
          contract with Overclock Labs in your respective jurisdiction. If you are accessing or using the Services on behalf of a legal entity or other type of
          organization, you represent and warrant that you are authorized to agree to these Terms on behalf of that entity or organization and represent to
          Overclock Labs that you have the power and authority to bind your legal entity or organization to these Terms. You further represent and warrant that
          you are not, and you are not acting on behalf of, a &quot;Prohibited Person,&quot; which means a: (i) Sanctioned Person; or (ii) Person that is a
          resident of or headquartered in a Sanctioned Jurisdiction or a Prohibited Jurisdiction.
        </p>
        <h3 className="mb-2 text-lg">2.2 Verification and Screening</h3>
        <p className="mb-4">
          You may be required to provide us directly, or through a third party, certain information and documentation. You represent and warrant that any
          information and documentation that you provide to us, whether as part of the Services or otherwise, is complete and accurate. We may employ various
          measures to comply with our anti-money laundering obligations and otherwise prevent the misuse of the Services. These verification and screening
          procedures may include, without limitation, checking the information you provide against sanctions lists issued by any governmental authority
          prohibiting or limiting business activities or transactions with any Person. You hereby authorize us, directly or through a third party, to make
          inquiries that we consider necessary to verify your identity and/or protect against the misuse of the Services. We will have no liability or
          responsibility for any permanent or temporary inability to access or use the Services as a result of any identity verification or screening procedure.
        </p>
        <h3 className="mb-2 text-lg">2.3 User Accounts</h3>
        <p className="mb-4">
          You represent and warrant that all information you submit when you create your account is accurate, current, and complete, and that you will keep your
          account information accurate, current, and complete. You are solely responsible for any and all activity that occurs on your account, whether
          authorized by you or not, and you must keep your account information secure. You are responsible for keeping your account information up to date,
          including the information that allows you to receive any notices or alerts that we may send you. In case of a dispute about account ownership, we
          reserve the right to determine ownership to an account based on our reasonable judgment and/or our independent investigation. However, if we cannot
          make such a determination, we reserve the right to avoid doing so and/or suspend a user&apos;s account until the parties disputing such ownership
          reach a resolution.
        </p>
        <h2 className="mb-2 text-xl">3. Organizations and Members</h2>
        <p className="mb-4">
          If you create an Organization, accept an invitation to join an Organization, or use the Services through an Organization, you do so on behalf of that
          Organization. Where an Organization is used on behalf of a legal entity or other organization, the Owner who creates it and each Member who uses it
          represents and warrants that they are authorized to do so as described in Section 2.1, and that entity or organization is bound by these Terms.
          References in these Terms to &quot;you&quot; and &quot;your account&quot; include the Organization, as the context requires.
        </p>
        <p className="mb-4">
          Owners are responsible for the Organization&apos;s account and for all activity that occurs through it, including the acts and omissions of its
          Members and of any API key, application, or third party given access to the Organization under Section 4.2, whether or not that activity was
          authorized by an Owner. Owners and admins may invite and remove Members and change their roles and Project access. Overclock Labs is not responsible
          for a Member&apos;s access to or use of the Organization&apos;s deployments, data, or billing information in accordance with the role and Project
          access assigned to that Member. If there is a dispute about control of an Organization, Section 2.3 applies to the Organization as it applies to an
          account.
        </p>
        <p className="mb-4">
          Compute Credits purchased for an Organization, the Organization&apos;s Payment Cards, billing records, and invoices, and the deployments and Projects
          created in the Organization belong to the Organization and not to the individual Member who made the purchase or created the deployment. Compute
          Credits cannot be transferred between Organizations, including between an Organization and a Personal Account, as set forth in Section 16.3(c).
        </p>
        <p className="mb-4">
          A Member who leaves or is removed from an Organization immediately loses access to the Organization and its Projects, and has no right to any of the
          Organization&apos;s Compute Credits, deployments, data, or refunds. Deployments created by that Member remain with the Organization and continue to
          run and be charged to the Organization&apos;s Compute Credit balance.
        </p>
        <p className="mb-4">
          Only an Owner may delete an Organization, and an Organization cannot be deleted while any of its deployments are running. Deleting an Organization is
          a closure of that Organization&apos;s account for purposes of Section 9.5: any unused Compute Credits in the Organization&apos;s balance are forfeited
          and are not refundable, except as set forth in Section 16.3, and the Owner will be asked to acknowledge the forfeiture before the Organization is
          deleted. If you delete your own account while you are the only Member of an Organization, that Organization is deleted with your account on the same
          terms. Overclock Labs may retain an Organization&apos;s payment, billing, and deployment records as required for legal, tax, audit, and accounting
          purposes.
        </p>
        <p className="mb-4">
          The billing details and tax identification number entered for an Organization are used for that Organization&apos;s invoices under Section 16.6 and to
          determine the tax status of its purchases under Section 17.2. If you provide a business name or tax identification number for an Organization, you
          represent that the Organization is used for business purposes.
        </p>
        <p className="mb-4">
          Promotional, bonus, and free Compute Credits, including any free trial and any first-purchase bonus, are limited to one per individual across all
          Organizations of which that individual is a Member, and a free trial is available only in a Personal Account. Overclock Labs may set and change limits
          on the number of Organizations an individual may create or join, the number of Projects in an Organization, and the number of Members in an
          Organization.
        </p>
        <h2 className="mb-2 text-xl">4. Third Party Services, Applications, and Waiver</h2>
        <h3 className="mb-2 text-lg">4.1 Third Party Services</h3>
        <p className="mb-4">
          The Services may include, without limitation, links to sites, technology, applications, products, services, materials, or resources, provided or made
          available by a third party, including for example, Stripe (collectively, &quot;Third Party Services&quot;). Your access and use of any Third Party
          Service is subject to the terms and policies of the applicable Third Party Service provider, including without limitation, Stripe&apos;s Connected
          Account Agreement, available at{" "}
          <Link href="https://stripe.com/legal/connect-account" target="_blank" rel="noopener noreferrer">
            https://stripe.com/legal/connect-account
          </Link>
          , the Stripe Services Agreement, available at{" "}
          <Link href="https://stripe.com/legal/ssa" target="_blank" rel="noopener noreferrer">
            https://stripe.com/legal/ssa
          </Link>
          , the Stripe Shop Terms of Use, available at{" "}
          <Link href="https://stripe.com/stripe-shop/legal" target="_blank" rel="noopener noreferrer">
            https://stripe.com/stripe-shop/legal
          </Link>
          , and Stripe&apos;s Privacy Policy, available at{" "}
          <Link href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer">
            https://stripe.com/privacy
          </Link>
          .
        </p>
        <p className="mb-4">
          We do not control or operate any Third Party Services. You acknowledge and agree that you are solely responsible for any and all costs and charges
          associated with your use of any Third Party Service. Our integration or inclusion of any Third Party Service does not imply endorsement or
          recommendation. You acknowledge and agree that we are not responsible for the availability, reliability, accuracy, or legitimacy of any Third Party
          Service (including any related websites, resources or links displayed therein). Any dispute you have with a Third Party Service including, without
          limitation, your intellectual property rights, is between you and the provider of that Third Party Service. Overclock Labs will not be responsible or
          liable for any damage or loss caused or alleged to be caused by, or in connection with, your use of, or reliance on, any Third Party Service.
        </p>
        <h3 className="mb-2 text-lg">4.2 Third Party Applications</h3>
        <p className="mb-4">
          If, and to the extent permitted by Overclock Labs, you grant express permission to a third party to access or connect to the Services, either through
          a third party&apos;s service or the Platform, you acknowledge that granting permission to such third party to take specific actions on your behalf
          does not relieve you of any of your responsibilities under these Terms. You are fully responsible for any act or omission of any such third party. You
          acknowledge and agree that you will not hold Overclock Labs responsible for, and will indemnify Overclock Labs from, any liability arising out of or
          related to any act or omission of any third party with access to your account, application, software, or other mechanism that you use to interact with
          the Services.
        </p>
        <h3 className="mb-2 text-lg">4.3 Waiver of Claims</h3>
        <p className="mb-4">
          To the maximum extent permitted by applicable law, you hereby waive any and all claims, demands, and damages of every kind or nature, known or
          unknown, suspected or unsuspected, disclosed or undisclosed, against Overclock Labs and its affiliates, and each of their respective officers,
          employees, agents, and successors arising out of or in any way related to any of the risks set forth herein. You also waive application of Section
          1542 of the Civil Code of the State of California, or any similar statute or law of any other jurisdiction. Section 1542 reads as follows: &quot;a
          general release does not extend to claims which the creditor does not know or suspect to exist in his or her favor at the time of executing the
          release, which if known by him or her must have materially affected his or her settlement with the debtor.&quot;
        </p>
        <h2 className="mb-2 text-xl">5. Risk Disclosures</h2>
        <p className="mb-4">
          You understand, accept, and agree to assume all of the various risks involved in the use of the Services, including all of the risks set forth in this
          Section.
        </p>
        <ul className="mb-4 list-disc pl-8">
          <li className="mb-2">
            The Protocol may be subject to forks or attacks on the security, integrity, and/or operation of the networks, including any network events. These
            events may affect features, functionality, operations, use, or properties of the Services, including your deployments.
          </li>
          <li className="mb-2">
            The Protocol or the Services may be targeted by malicious persons or individuals who may attempt to disrupt the Services or gain unauthorized access
            to your account or data. This includes but is not limited to malware, hacking, phishing, spoofing, social engineering, and distributed denial of
            service attacks.
          </li>
          <li className="mb-2">
            The public nature of the internet means that parts of the internet may be unreliable or unavailable at any given time. Interruption, delay,
            corruption, loss of data, the loss of confidentiality or privacy through the course of data transmission, or malware transmission may occur when
            transmitting data via the internet or other technology. This can result in your deployments or payments not being processed according to your
            instructions at the requested time or not at all. No technology is completely secure or safe.
          </li>
          <li className="mb-2">
            The Services may undergo significant changes over time. We may also limit control over how other participants use the Services and what Services are
            offered on or through the Platform. This could create the risk of the Services not meeting your expectations, for any number of reasons, including
            mistaken assumptions or analysis, a change in the design and/or implementation plans, and execution on or through the Services.
          </li>
          <li className="mb-2">
            We currently rely on our service providers for certain aspects of our operations including: cloud computing services and data centers that provide
            facilities, infrastructure, website functionality and access, components, and services, all of which are critical to our operations. Like most other
            online companies, because we rely on service providers, we face operational risk. Any interruption in the services provided by our service providers
            can impair our ability to provide the Services to you.
          </li>
          <li className="mb-2">
            Overclock Labs relies on third-party hosting vendors and data center facilities for aspects of its operations, and does not directly manage the
            operation of those vendors or facilities. Such third parties are vulnerable to financial, legal, regulatory, and labor issues, cybersecurity
            incidents, break-ins, computer viruses, denial-of-service attacks, sabotage, acts of vandalism, privacy breaches, service terminations, disruptions,
            interruptions, Force Majeure Events (defined below), and other events.
          </li>
          <li className="mb-2">
            You acknowledge and understand that you may be subject to scams and/or other types of fraud perpetrated by parties outside of our control. It is
            your responsibility to be aware of and protect against such misconduct. In the event that you are subject to such fraud, there is a risk of loss of
            your Compute Credits or data.
          </li>
          <li className="mb-2">
            The Protocol stores transaction data publicly and permanently. Information about your deployments, such as the deployment ID and Provider selected,
            may be recorded on the Akash blockchain, where it is publicly visible and cannot be deleted, removed, or reversed due to the nature of blockchain
            technology. You should not include personal data, passwords, or other secrets in your deployment configuration.
          </li>
          <li className="mb-2">
            We are subject to an extensive and rapidly evolving regulatory landscape, and any changes to any law or regulation could adversely impact our
            ability to offer the Services and/or your use or access to the Services. Such regulatory change may also impact your legal obligations with respect
            to your use of the Services.
          </li>
          <li className="mb-2">
            Access to Resources is paid for using prepaid Compute Credits, which are denominated in U.S. Dollars and consumed as you use Resources. Compute
            Credits are not a deposit, are not redeemable for cash or any Digital Asset, cannot be transferred or withdrawn, and are non-refundable once
            purchased, as set forth in Section 16.3.
          </li>
        </ul>
        <h2 className="mb-2 text-xl">6. Acknowledgements and Covenants</h2>
        <p className="mb-4">
          By accessing or using the Services, you acknowledge, represent, and warrant, in each case as applicable, each of the items contained in this Section
          and all of its subsections.
        </p>
        <h3 className="mb-2 text-lg">6.1 Acknowledgement and Assumption of Risks</h3>
        <p className="mb-4">
          You represent and warrant that you have received a copy of, have carefully read, understand, accept, and agree to assume all of the risks involved in
          the use of the Services, including without limitation, the risks specifically set forth in these Terms. You agree that Overclock Labs shall not be
          liable to you for any loss, damage, expense, or liability that are or may relate to any of the risks specifically set forth herein. Further, you
          represent that you are able to bear any financial or other loss associated with or that may otherwise relate to your access or use of the Services.
        </p>
        <h3 className="mb-2 text-lg">6.2 Non-Reliance</h3>
        <p className="mb-4">
          You represent that you are not relying on (and will not at any time rely on) any communication (written or oral) of Overclock Labs as a guarantee of
          the performance, availability, or suitability of any Resources or Provider. You have made your own independent decision that the Services are suitable
          and appropriate for you.
        </p>
        <h2 id="prohibited-use" className="mb-2 text-xl">
          7. Prohibited Use
        </h2>
        <p className="mb-4">
          You may not use the Services to engage in the following categories of activity (each a &quot;Prohibited Use&quot;). The specific types of activities
          listed below are representative, but not exhaustive.
        </p>
        <ul className="mb-4 list-disc pl-8">
          <li className="mb-2">
            <strong>Unlawful Activity.</strong> Activity which, in any way, would violate, or assist in violation of, any law, statute, ordinance, or
            regulation, sanctions programs administered in the countries where Overclock Labs offers the Services, or which would involve proceeds of any
            unlawful activity, including without limitation publishing, distributing, or disseminating any unlawful material or information.
          </li>
          <li className="mb-2">
            <strong>Abuse of Others.</strong> Interfere with another individual&apos;s access to or use of the Services including without limitation any
            activity that may: exploit, harm, or attempt to exploit or harm minors in any way by exposing them to inappropriate content; defame, abuse, extort,
            harass, stalk, threaten, or otherwise violate or infringe the legal rights of others; ask for personally identifiable information, or otherwise
            transmit, or procure the sending of, any advertising or promotional material, including any &quot;junk mail,&quot; &quot;chain letter,&quot;
            &quot;spam,&quot; or any other similar solicitation; impersonate or attempt to impersonate Overclock Labs, an employee, another user, or any other
            person or entity associated with Overclock Labs (including, without limitation, by using email addresses, screen names, similarly named or commonly
            misspelled URLs); engage in any other conduct that restricts or inhibits anyone&apos;s use or enjoyment of the Services; or incite, threaten,
            encourage, or promote hate, racial intolerance, or violent acts against others.
          </li>
          <li className="mb-2">
            <strong>Fraud.</strong> Activity which operates to deceive or defraud, or attempt to deceive or defraud, Overclock Labs, any users or any other
            person, including without limitation providing any false, inaccurate, or misleading information whether directly through the Services or through an
            external means that affects the Services with the intent to unlawfully obtain the property of another or to provide knowingly or recklessly false
            information, including without limitation in any way that causes inaccuracy among the content on the Services.
          </li>
          <li className="mb-2">
            <strong>Abusive Activity.</strong> Activity that may cause the Services, the Services underlying blockchain networks or technologies, or any other
            functionality with which the Services interact, to work other than as intended; damage the reputation of Overclock Labs or impair any of our legal
            rights or interests; violate any applicable laws concerning, or otherwise damages, the integrity of the Services, or any other service or software
            which relies on the Services; disable, overburden, damage, impair, or interfere with the Services, including the ability to engage in real time
            activities through the Services; involve the use of any robot, spider, or other automatic device, process, or means to access the Services for any
            purpose, including monitoring or copying any of the material on the Services; attempt to gain unauthorized access to, interfere with, damage, or
            disrupt any parts of the Services, the server on which the Services or information in connection with the Services is stored, or any server,
            computer, or database connected to the Services, including any underlying blockchain.
          </li>
          <li className="mb-2">
            <strong>Intellectual Property Infringement.</strong> Violate the legal rights (including the rights of publicity and privacy) of others or contain
            any material that could give rise to any civil or criminal liability under applicable law or regulation or that otherwise may be in conflict with
            these Terms; engage in transactions involving items that infringe or violate any copyright, trademark, right of publicity or privacy, or any other
            proprietary right under the law, including but not limited to sales, distribution, or access to counterfeit music, software, or other licensed
            materials without the appropriate authorization from the rights holder; use of Overclock Labs or Akash intellectual property, name, or logo,
            including use of any Overclock Labs or Akash trade or service mark, without express consent of Overclock Labs or in a manner that otherwise harms
            Overclock Labs or the Akash brand; any action that implies an untrue endorsement by or affiliation with Overclock Labs.
          </li>
        </ul>
        <p className="mb-4">
          You agree and represent that you will not engage in any Prohibited Use in connection with the Services. You further represent and warrant that you:
          (a) will abide by any and all applicable laws of the jurisdiction where you are located while using the Platform or the Services; (b) will comply with
          all local, national, and international practices regarding internet use; (c) have obtained sufficient information about the Services and other
          services or products in connection with the Services to make an informed decision in regard to your use of the Services; (d) will bear the full
          responsibility for any and all activities that occurs in connection with your use or access to the Services including without limitation interacting
          with the Services, disclosing, or publishing information, clicking to agree with various agreements, and uploading and submitting various documents or
          information; and (e) are the authorized holder of any Payment Card you use with the Services.
        </p>
        <h2 className="mb-2 text-xl">8. Sanctions &amp; Export Controls</h2>
        <p className="mb-4">
          You may not use the Services or purchase any Resources in, or for the benefit of, any Sanctioned Person, Sanctioned Jurisdiction, or Prohibited
          Jurisdiction, or in any manner that would violate any Sanctions Law. Overclock Labs does not claim, and cannot guarantee, that the Services or any
          Resources are or will be appropriate or available for any location or jurisdiction, comply with the laws of any location or jurisdiction, or comply
          with laws governing export, import, or foreign use.
        </p>
        <h2 className="mb-2 text-xl">9. Suspension, Termination, and Effect of Termination</h2>
        <h3 className="mb-2 text-lg">9.1 Grounds for Suspension or Termination</h3>
        <p className="mb-4">
          Overclock Labs may suspend or terminate your account or your access to all or part of the Services for any of the following: (a) a Prohibited Use
          under Section 7; (b) a violation of Section 8, or a determination that you are a Sanctioned Person or are located in or a resident of a Sanctioned
          Jurisdiction or Prohibited Jurisdiction; (c) fraud, or improper or repeated Chargebacks as described in Section 16.4; (d) a Compute Credit balance
          that is insufficient or negative as described in Section 16.4; (e) any other breach of these Terms; or (f) a legal, regulatory, or risk-management
          requirement. Overclock Labs may also modify or discontinue all or any portion of the Services. You may cancel your access to the Services at any time
          through the Platform.
        </p>
        <h3 className="mb-2 text-lg">9.2 Suspension Compared to Termination</h3>
        <p className="mb-4">
          Suspension is a temporary measure. For example, access suspended for an insufficient or negative balance may be restored once the balance is funded.
          Termination is final and ends your account and your access to the Services.
        </p>
        <h3 className="mb-2 text-lg">9.3 Low-Balance Sequence</h3>
        <p className="mb-4">
          If your Compute Credit balance falls below a threshold stated on the Platform, Overclock Labs may notify you and allow a grace period during which you
          may fund your account. If the balance is not funded within that period, Overclock Labs or the applicable Provider may suspend the affected deployment,
          and, if the balance remains insufficient, terminate it. Suspension or termination of a deployment under this Section is without liability to Overclock
          Labs.
        </p>
        <h3 className="mb-2 text-lg">9.4 Effect of Termination; Data</h3>
        <p className="mb-4">
          On termination, suspension, or closure of your account, your right to access the Services ends. After termination, Overclock Labs will allow a
          wind-down period, stated on the Platform, during which you may export your data before it is deleted. Following that period, data associated with the
          terminated deployment or account may be permanently deleted. You remain responsible for maintaining your own backups, and Overclock Labs is not
          responsible for data that you do not export within the wind-down period.
        </p>
        <h3 className="mb-2 text-lg">9.5 Compute Credits on Termination</h3>
        <p className="mb-4">
          If your account is suspended, your Compute Credits remain in your account and may be used once your access is restored. If Overclock Labs terminates
          your account under Section 9.1(a), (c), (d), or (e), or if you close your account, any unused Compute Credits are forfeited and are not refundable,
          except as set forth in Section 16.3. If Overclock Labs discontinues the Services, or terminates your account under Section 9.1(f) or otherwise without
          cause, Overclock Labs will refund the unused balance of your purchased Compute Credits to the Payment Card used for the purchase or by another
          reasonable method, unless applicable law prohibits the refund; promotional or free Compute Credits are not refunded. If your account is terminated
          under Section 9.1(b), any unused Compute Credits will be handled as required by applicable Sanctions Law. This Section 9.5 governs the treatment of
          Compute Credits on termination.
        </p>
        <h3 className="mb-2 text-lg">9.6 No Liability; Cooperation with Authorities</h3>
        <p className="mb-4">
          Except as set forth in Section 9.5, Overclock Labs will not be liable for any losses resulting from any modification of the Services or from any
          suspension or termination of your access under this Section 9. Overclock Labs has the right to cooperate with any law enforcement authority or court
          order requesting or directing disclosure of the identity or other information of anyone posting materials on or through the Services. You waive and
          hold harmless Overclock Labs and its affiliates, licensees, and service providers from any claims resulting from any action taken during, or as a
          consequence of, any such investigation.
        </p>
        <h2 className="mb-2 text-xl">10. Intellectual Property Rights</h2>
        <h3 className="mb-2 text-lg">10.1 Overclock Labs Materials</h3>
        <p className="mb-4">
          The Services and its entire contents, features, and functionality including but not limited to all information, software, text, displays, images,
          video, and audio, the design, selection, and arrangement thereof, and the &quot;look and feel&quot; of the Services, except any open source software,
          are owned by Overclock Labs (&quot;Overclock Labs Materials&quot;), its licensors, or other providers of such material and are protected by applicable
          and/or international copyright, trademark, patent, trade secret, and other intellectual property or proprietary rights laws.
        </p>
        <h3 className="mb-2 text-lg">10.2 Limitations on Use</h3>
        <p className="mb-4">
          In connection with your use of the Services, you may use the Overclock Labs Materials solely as authorized by us for as long as we permit you to
          continue accessing the Services. Without limiting the foregoing, you agree not to: (a) resell, lease, lend, share, distribute, or otherwise permit any
          third party to use the Services, Overclock Labs Materials, or use the Services or Overclock Labs Materials in any service bureau environment; (b)
          modify or create derivative works of the Services or Overclock Labs Materials, or any portion thereof, or any data or information received by you in
          connection therewith; (c) frame, display, or incorporate the Services or Overclock Labs Materials in any website or any other work of authorship in a
          manner that implies any affiliation with Overclock Labs other than of your use of the Services; (d) decompile, disassemble, reverse engineer, or
          attempt to discover the source code of the Services or Overclock Labs Materials; (e) use the Services or Overclock Labs Materials to design, develop,
          or create any competing product or service; or (f) otherwise use the Services or Overclock Labs Materials for any commercial or noncommercial purpose
          other than their intended purposes determined at Overclock Labs&apos; discretion.
        </p>
        <h3 className="mb-2 text-lg">10.3 Rights We Grant You</h3>
        <p className="mb-4">
          We hereby permit you to use and access the Services, provided that you comply with these Terms. If any software, content, or other materials owned or
          controlled by us are distributed to you as part of your use of the Services, we hereby grant you a non-sublicensable, non-transferable, and
          non-exclusive right and license to execute, access, and display such software, content, and materials provided to you as part of the Services, in each
          case for the sole purpose of enabling you to use the Services as permitted by these Terms.
        </p>
        <h3 className="mb-2 text-lg">10.4 Reservation of Rights</h3>
        <p className="mb-4">
          If your use or access to the Services is in breach of these Terms, your right to access the Services will stop immediately and you must, at our sole
          option, return or destroy any copies of the materials that you made directly or indirectly from the Services. No right, title, or interest in or to
          the Services is transferred to you, and all rights not expressly granted are reserved by Overclock Labs. You may freely use any open-sourced
          materials, up to the limits and in accordance with the requirements of those materials&apos; open-source licenses. Any use of the Services not
          expressly permitted by these Terms is a breach of these Terms and may violate copyright, trademark, and other applicable laws.
        </p>
        <h3 className="mb-2 text-lg">10.5 Trademarks</h3>
        <p className="mb-4">
          Overclock Labs&apos; name, the terms &quot;Akash,&quot; &quot;Akash Network,&quot; &quot;Akash Console,&quot; &quot;Akash Console Air,&quot; and all
          related names, logos, product and/or service names, designs, and slogans are trademarks of Overclock Labs, its affiliates, or licensors. You agree not
          to use such marks without the prior express written permission of Overclock Labs.
        </p>
        <h2 className="mb-2 text-xl">11. Platform Content</h2>
        <p className="mb-4">
          We do not warrant the accuracy, completeness, or usefulness of any materials or information that we or a third party present on or through the
          Services. Such information is made available solely for general information and education purposes. Any information posted to the Services should not
          be construed as an intention to form a contract. We disclaim all liability and responsibility arising from any reliance placed on such information or
          materials by you, any other user or person who may be informed of any of the Services&apos; contents, or by the actions or omissions of others
          interacting with the Services.
        </p>
        <h2 className="mb-2 text-xl">12. Interactions with other Users</h2>
        <p className="mb-4">
          You are responsible for your interactions with other users, including other Tenants or Providers, as applicable, on or through the Services. While we
          reserve the right to monitor interactions between users, we are not obligated to do so, and we cannot be held liable for your interactions with other
          users, or for any user&apos;s actions or inactions. If you have a dispute with one or more users, now or in the future, you agree to release Overclock
          Labs (and our affiliates and subsidiaries, and our and their respective officers, directors, employees, and agents) from claims, demands, and damages
          (actual and consequential) of every kind and nature, known and unknown, arising out of or in any way connected with such disputes. In entering this
          release, you expressly waive any protections (whether statutory or otherwise) that would otherwise limit the coverage of this release to include only
          those claims which you may know or suspect to exist in your favor at the time of agreeing to this release.
        </p>
        <h2 className="mb-2 text-xl">13. Promotions</h2>
        <p className="mb-4">
          Overclock Labs may make available special offers or conduct promotions for qualifying users. Subject to applicable laws, Overclock Labs may establish
          qualifying criteria to participate in any special promotions at its sole discretion. Any benefits associated with any promotions are limited to one
          per user. Overclock Labs may revoke any special offer at any time and for any reason without advance notice to you. Overclock Labs is under no
          obligation to make available special offers to all Overclock Labs users.
        </p>
        <h2 className="mb-2 text-xl">14. Feedback</h2>
        <p className="mb-4">
          Any questions, suggestions, ideas, feedback, reviews, or other information or materials regarding the Services provided by you to Overclock Labs
          (collectively, &quot;Feedback&quot;) are non-confidential. Overclock Labs will be entitled to the unrestricted use and dissemination of Feedback for
          any purpose, commercial or otherwise without acknowledgment, attribution, or compensation to you. You hereby assign to Overclock Labs all right,
          title, and interest to Feedback together with all associated intellectual property rights and waive any claim for, acknowledgement or compensation
          based on any Feedback or any modifications made based on any Feedback.
        </p>
        <h2 className="mb-2 text-xl">15. Relationship of the Parties</h2>
        <p className="mb-4">
          Overclock Labs is not your broker, intermediary, agent, or advisor and has no fiduciary relationship or obligation to you in your use of the Services.
          Overclock Labs does not provide tax or legal advice, and you are solely responsible for any decision or other act that you make when using the
          Services. Overclock Labs may provide educational material or information on the Platform, through the Services, social media account, or other channel
          of communication. No communication or information provided to you by Overclock Labs is intended as, or shall be considered or construed as, advice. To
          the fullest extent permissible by law, you agree that your access or use of the Services does not cause Overclock Labs or any user to owe fiduciary
          duties or liabilities to you or any third party. Further, you acknowledge and agree to the fullest extent such duties or liabilities are afforded by
          law or by equity, those duties and liabilities are hereby irrevocably disclaimed, waived, and eliminated, and that Overclock Labs shall be held
          completely harmless in relation thereof.
        </p>
        <h2 className="mb-2 text-xl">16. Charges and Fees</h2>
        <h3 className="mb-2 text-lg">16.1 Our Charges and Fees</h3>
        <p className="mb-4">
          We may, in our sole discretion and at any time, set or modify the fees for the Services. If we decide to set or modify fees for the Services, the fee
          schedule will be made available on the Platform. We will notify you by email or through the Platform at least seven (7) days before any increase in
          the fees we charge for the Services takes effect. This notice requirement does not apply to prices for Resources, which are set by Providers. Refunds
          are governed by Section 16.3.
        </p>
        <h3 className="mb-2 text-lg">16.2 Funding Your Account; Payment Cards; Compute Credits</h3>
        <p className="mb-4">
          You fund your account and purchase Compute Credits with an accepted debit or credit card (&quot;Payment Card&quot;) through our payment processor,
          Stripe. You are responsible for keeping your Payment Card information updated and accurate throughout the term of this Agreement. Onchain, per-block
          payment using your own digital asset wallet is a separate product (Akash Console Air) and is governed by the Akash Console Air Terms of Service, not
          by this Agreement.
        </p>
        <p className="mb-4">
          When you fund your account, Compute Credits equal to the U.S. Dollar amount you pay, excluding taxes, are added to your account balance and are
          available to pay for Resources. Prices for Resources are determined by Providers and not by Overclock Labs, and charges for the Resources you use are
          deducted from your Compute Credit balance in real time. Delivery of access to Resources is performed solely by the Provider upon your successful
          payment. Settlement of payments to Providers is processed through the Akash Network protocol.
        </p>
        <p className="mb-4">
          Compute Credits are non-transferable and are redeemable solely to pay Providers for Resources through the Platform. Compute Credits are not stored or
          held in an electronic money account and do not qualify as a &quot;deposit&quot;; they are not a representation of money or funds, are not legal
          tender, and have no cash value. By accepting this Agreement, you acknowledge and agree that your Compute Credits are not protected by the Federal
          Deposit Insurance Corporation (&quot;FDIC&quot;) or any deposit guarantee scheme, and that the funds used to purchase Compute Credits will not be
          safeguarded. Your funding of your account and use of Compute Credits is solely at your own risk.
        </p>
        <p className="mb-4">
          Notwithstanding the foregoing, we will facilitate &quot;Chargebacks&quot; for any successfully disputed fees paid in connection with the Services if
          directed by Stripe. A &quot;Chargeback&quot; occurs when a credit card payment is reversed by your card issuer or payment provider, typically due to a
          dispute, fraud claim, or unauthorized transaction. Chargebacks are subject to Stripe&apos;s terms and conditions found here:{" "}
          <Link href="https://stripe.com/docs/disputes" target="_blank" rel="noopener noreferrer">
            https://stripe.com/docs/disputes
          </Link>
          .
        </p>
        <h3 className="mb-2 text-lg">16.3 No Refunds; Limited Exceptions</h3>
        <p className="mb-4 font-bold">
          ALL PURCHASES OF COMPUTE CREDITS ARE FINAL. EXCEPT AS SET FORTH IN THIS SECTION 16.3 AND TO THE FULLEST EXTENT PERMITTED UNDER APPLICABLE LAW, ALL
          AMOUNTS YOU PAY TO FUND YOUR ACCOUNT OR TO PURCHASE COMPUTE CREDITS ARE NON-REFUNDABLE, AND NO REFUNDS OR CREDITS OF ANY KIND WILL BE GIVEN, IN WHOLE
          OR IN PART, ONCE A PURCHASE TRANSACTION IS COMPLETED.
        </p>
        <p className="mb-4">Without limiting the foregoing or Section 16.1, you acknowledge and agree that:</p>
        <ul className="mb-4 list-disc pl-8">
          <li className="mb-2">
            (a) Compute Credits are prepaid and are consumed as you use Resources; a purchase of Compute Credits, once completed, cannot be reversed, cancelled,
            or unwound by Overclock Labs, except as set forth in this Section 16.3;
          </li>
          <li className="mb-2">
            (b) Compute Credits have no cash value and are not redeemable, exchangeable, or convertible into cash, cash equivalents, or any Digital Asset; they
            may be used only to pay Providers for Resources through the Platform;
          </li>
          <li className="mb-2">(c) Compute Credits are non-transferable and may not be sold, assigned, withdrawn, or moved to any other account;</li>
          <li className="mb-2">
            (d) Except as set forth in this Section 16.3, Overclock Labs does not offer refunds for unused Compute Credits, for Compute Credits remaining upon
            the termination, suspension, or closure of your account (except as set forth in Section 9.5), or on account of your decision not to use the
            Services; and
          </li>
          <li className="mb-2">
            (e) any statement appearing in the Protocol&apos;s documentation, governance materials, roadmap, or any third-party materials suggesting that
            Compute Credits may be refundable or redeemable does not create any right to a refund from Overclock Labs and does not modify this Section 16.3.
          </li>
        </ul>
        <p className="mb-4">
          <strong>Withdrawal Right for EU and UK Consumers.</strong> If you are a consumer resident in the European Union or the United Kingdom, meaning an
          individual acting for purposes outside your trade, business, craft, or profession, you may withdraw from a purchase of Compute Credits within fourteen
          (14) days after the purchase without giving any reason. When you complete a purchase, you expressly request that we begin providing the Services
          immediately, during the withdrawal period, and you acknowledge that you lose your right of withdrawal once the Services have been fully provided. To
          withdraw, email{" "}
          <Link href="mailto:legal@ovrclk.com" target="_blank" rel="noopener noreferrer">
            legal@ovrclk.com
          </Link>{" "}
          within the withdrawal period and identify the purchase. We will refund the amount you paid for that purchase, less the value of the Compute Credits
          from that purchase that you have already used and subject to Section 16.5, within fourteen (14) days after we receive your request, to the Payment
          Card used for the purchase. This right does not apply to business customers or to promotional or free Compute Credits.
        </p>
        <p className="mb-4">
          <strong>Refunds at Our Discretion.</strong> Overclock Labs may, at its sole discretion, refund all or part of a purchase of Compute Credits where (i)
          the charge was made in error, such as a duplicate or accidental purchase, and you notify us promptly and before the Compute Credits from that purchase
          are used; or (ii) a technical failure of the Platform or a billing error by Overclock Labs prevented you from using Compute Credits you purchased or
          caused you to be charged incorrectly. Overclock Labs may instead restore the affected Compute Credits to your account. Any refund under this paragraph
          is subject to Section 16.5, is a one-time accommodation, and does not create any obligation to issue refunds in other circumstances or to other users.
        </p>
        <p className="mb-4">
          This Section 16.3 does not limit the Chargeback process described in Section 16.2. Nothing in this Section is intended to waive, disclaim, or limit
          any right to a refund that cannot be waived, disclaimed, or limited under applicable law. If you are a consumer in another jurisdiction that provides
          mandatory withdrawal, cancellation, or refund rights, those rights continue to apply to the extent required by law, and Overclock Labs will honor them
          where they apply.
        </p>
        <h3 className="mb-2 text-lg">16.4 Payment Authorization; Insufficient Balance; Payment Disputes</h3>
        <p className="mb-4">
          By funding your account or purchasing Compute Credits, you authorize Overclock Labs and its third-party payment processor (currently Stripe) to charge
          your selected Payment Card for the amount of your purchase, together with any applicable taxes, at the time of purchase, and you agree that no
          additional notice or consent is required. If you enable any automatic funding, &quot;auto-refill,&quot; or recurring top-up feature, you authorize
          Overclock Labs and its payment processor to charge your Payment Card on a recurring basis in the amount and at the frequency or balance threshold you
          select, until you disable the feature through the Platform.
        </p>
        <p className="mb-4">
          You remain responsible for all charges incurred for Resources you deploy through the Platform. If your Compute Credit balance is insufficient to cover
          charges owed to a Provider, or otherwise becomes negative, Overclock Labs or the applicable Provider may suspend, throttle, or terminate the affected
          deployment without liability, and you agree to promptly fund your account or pay the amounts owed.
        </p>
        <p className="mb-4">
          You agree not to initiate a Chargeback or payment dispute for validly incurred charges or for completed, non-refundable purchases of Compute Credits.
          If you initiate a Chargeback that we determine to be improper, or engage in a pattern of Chargebacks, we may (without limiting Section 16.2) suspend
          or terminate your access to the Services, revoke or offset an equivalent amount of Compute Credits, and recover the disputed amounts together with any
          related fees and costs.
        </p>
        <h3 className="mb-2 text-lg">16.5 Promotional and Free Compute Credits</h3>
        <p className="mb-4">
          We may from time to time issue promotional, bonus, or free Compute Credits. Except to the extent required by law, promotional or free Compute Credits:
          (a) are provided at no charge and are non-refundable and have no cash value; (b) are non-transferable; (c) may expire and may be subject to additional
          conditions disclosed at the time of the offer; and (d) may be modified, suspended, or revoked by Overclock Labs at any time. Promotional or free
          Compute Credits are not purchased, are not subject to the Chargeback process, and are otherwise subject to Section 16.3. For purposes of calculating
          any refund, promotional or free Compute Credits are treated as used first, and purchased Compute Credits are treated as used in the order in which
          they were purchased. If a purchase of Compute Credits is refunded or reversed for any reason, including a withdrawal or refund under Section 16.3 or a
          Chargeback, any promotional or bonus Compute Credits granted in connection with that purchase are forfeited, and the value of any such promotional or
          bonus Compute Credits that you have already used will be deducted from the refund or recovered from you.
        </p>
        <h3 className="mb-2 text-lg">16.6 Invoices</h3>
        <p className="mb-4">
          For each card payment, Overclock Labs makes an invoice available to you through the Platform, and you may download invoices for your past card
          payments through the Platform. Each invoice reflects the amount you paid, the Compute Credits added to your account, any taxes charged, and the
          billing details and any tax identification number you provide. You are responsible for the accuracy of your billing details, including any business
          name, address, and tax identification number you enter, and for keeping that information current.
        </p>
        <h2 className="mb-2 text-xl">17. General Service Terms</h2>
        <h3 className="mb-2 text-lg">17.1 Blockchain Technology</h3>
        <p className="mb-4">
          The Resources you lease through the Services are provisioned through the Protocol, which relies on blockchain software and other software,
          applications, and systems. These technologies are still developing, are subject to change, and may not always operate as intended. A defining feature
          of blockchain technology is that its entries are immutable, which means, as a technical matter, they generally cannot be deleted or modified by
          anyone.
        </p>
        <h3 className="mb-2 text-lg">17.2 Taxes</h3>
        <p className="mb-4">
          Except for Sales Taxes (defined below) collected by Overclock Labs under this Section 17.2, you are responsible for determining and paying any taxes
          that apply to your use of the Services. No communication or information provided to you by Overclock Labs is intended as, or considered or construed
          as, legal or tax advice. All amounts you pay for the Services are exclusive of taxes. Prices for Resources and Compute Credits do not include, and you
          are responsible for, any sales, use, value-added, goods-and-services, or similar taxes (&quot;Sales Taxes&quot;), excluding taxes on Overclock
          Labs&apos; net income. Where Overclock Labs determines that it has an obligation to collect Sales Taxes on your purchase of Compute Credits or the
          Services, Overclock Labs (or its payment processor) may collect and remit such Sales Taxes in addition to the amount of your purchase. Overclock Labs
          may begin collecting Sales Taxes in any jurisdiction at any time, and any Sales Taxes will be shown to you before you complete your purchase.
        </p>
        <p className="mb-4">
          Where Overclock Labs is required to charge value-added tax (&quot;VAT&quot;), goods-and-services tax, or a similar tax on your purchase, that tax is
          calculated based on the billing location and tax status you provide, is added to the amount of your purchase, and is shown on your invoice together
          with any tax registration number Overclock Labs is required to display. If you are a business customer in the European Union, the United Kingdom, or
          another jurisdiction that operates a reverse-charge or similar mechanism, you may provide a valid VAT or other tax identification number, and where
          that mechanism applies you are responsible for self-accounting for VAT at the rate applicable in your jurisdiction. You represent that any tax
          identification number you provide is valid and issued to you. Whether and how VAT or any other tax applies depends on your own circumstances, and you
          should consult your own tax advisor.
        </p>
        <h2 className="mb-2 text-xl">18. WARRANTY DISCLAIMER</h2>
        <p className="mb-4">
          Overclock Labs has no oversight on or control over the Protocol. You are responsible for your use of the Services, the functionalities that you
          enable, deployments made through the Services, and access or use of the information derived thereof. You are solely responsible for complying with all
          applicable laws related to your activities that directly or indirectly incorporate our provision of the Services. You acknowledge and understand
          Overclock Labs is not registered nor licensed with, nor have the Services or the software contained therein been reviewed by any securities,
          commodities, or other financial or banking regulator. You further understand that we cannot and do not guarantee or warrant that files available for
          download from the Services will be free of viruses or other destructive code. You are responsible for implementing sufficient procedures and
          checkpoints to satisfy your particular requirements for: (a) anti-virus protection and accuracy of data input and output; (b) your participation in
          and use of the Protocol and related technologies; and (c) maintaining a means external to our site to reconstruct any lost data.
        </p>
        <p className="mb-4 font-bold">
          TO THE FULLEST EXTENT PROVIDED BY LAW, IN NO EVENT WILL OVERCLOCK LABS, ITS AFFILIATES, SERVICE PROVIDERS, OR ANY OF THEIR RESPECTIVE OFFICERS,
          DIRECTORS, AGENTS, JOINT VENTURERS, EMPLOYEES, OR REPRESENTATIVES BE LIABLE FOR ANY LOSS OR DAMAGE CAUSED BY A DISTRIBUTED DENIAL-OF-SERVICE ATTACK,
          MAN-IN-THE-MIDDLE ATTACK, VIRUS, OR OTHER TECHNOLOGICALLY HARMFUL MATERIAL THAT MAY INFECT YOUR COMPUTER EQUIPMENT, COMPUTER PROGRAMS, DATA, OR OTHER
          PROPRIETARY MATERIAL DUE TO YOUR USE OF THE SERVICES, THE PROTOCOL, THE OVERCLOCK LABS MATERIALS, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR
          ON BEHALF OF OVERCLOCK LABS THROUGH THE SERVICES, OR YOUR DOWNLOADING OF ANY MATERIAL POSTED ON IT, OR ON ANY THIRD PARTY WEBSITE LINKED TO IT.
        </p>
        <p className="mb-4 font-bold">
          YOUR USE OF THE SERVICES AND ANY SERVICES CONTENT IS AT YOUR SOLE RISK. THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, AND ANY PRODUCT,
          SERVICE OR OTHER ITEM PROVIDED BY OR ON BEHALF OF OVERCLOCK LABS ARE PROVIDED ON AN &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; BASIS. TO THE
          FULLEST EXTENT LEGALLY PERMISSIBLE, IN NO EVENT WILL OVERCLOCK LABS, ITS AFFILIATES, SERVICE PROVIDERS, OR ANY OF THEIR RESPECTIVE OFFICERS,
          DIRECTORS, AGENTS, JOINT VENTURERS, EMPLOYEES, OR REPRESENTATIVES BE LIABLE FOR, AND EXPLICITLY DISCLAIM, ANY AND ALL REPRESENTATIONS OR WARRANTIES OF
          ANY KIND RELATED TO THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON BEHALF OF
          OVERCLOCK LABS WHETHER EXPRESS, IMPLIED, OR STATUTORY, INCLUDING (WITHOUT LIMITATION) THE WARRANTIES OF MERCHANTABILITY, NON-INFRINGEMENT, AND FITNESS
          FOR A PARTICULAR PURPOSE. NEITHER OVERCLOCK LABS, ITS AFFILIATES, SERVICE PROVIDERS, OR ANY OF THEIR RESPECTIVE OFFICERS, DIRECTORS, AGENTS, JOINT
          VENTURERS, EMPLOYEES, OR REPRESENTATIVES MAKES ANY WARRANTY OR REPRESENTATION WITH RESPECT TO THE COMPLETENESS, SECURITY, RELIABILITY, QUALITY,
          ACCURACY, OR AVAILABILITY OF THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, AND/OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON
          BEHALF OF OVERCLOCK LABS.
        </p>
        <p className="mb-4 font-bold">
          OVERCLOCK LABS, ITS AFFILIATES, SERVICE PROVIDERS, OR ANY OF THEIR RESPECTIVE OFFICERS, DIRECTORS, AGENTS, JOINT VENTURERS, EMPLOYEES, OR
          REPRESENTATIVES DO NOT REPRESENT OR WARRANT THAT: (A) ACCESS TO THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, OR ANY PRODUCT, SERVICE OR
          OTHER ITEM PROVIDED BY OR ON BEHALF OF OVERCLOCK LABS WILL BE CONTINUOUS, UNINTERRUPTED, TIMELY, WITHOUT DELAY, ERROR-FREE, SECURE, OR FREE FROM
          DEFECTS; (B) THE INFORMATION CONTAINED OR PRESENTED ON THE SERVICES, THE OVERCLOCK LABS MATERIAL, OR THE PROTOCOL IS ACCURATE, RELIABLE, COMPLETE,
          CONCISE, CURRENT, OR RELEVANT; (C) THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON
          BEHALF OF OVERCLOCK LABS OR ANY SOFTWARE CONTAINED THEREIN WILL BE FREE FROM DEFECTS, MALICIOUS SOFTWARE, ERRORS, OR ANY OTHER HARMFUL ELEMENTS, OR
          THAT ANY OF SUCH WILL BE CORRECTED; OR (D) THE SERVICES, THE OVERCLOCK LABS MATERIALS, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON BEHALF
          OF OVERCLOCK LABS WILL MEET ANY USER&apos;S EXPECTATIONS.
        </p>
        <p className="mb-4 font-bold">
          NO INFORMATION OR STATEMENT THAT WE MAKE, INCLUDING DOCUMENTATION OR PRIVATE COMMUNICATION, SHOULD BE TREATED AS OFFERING ANY WARRANTY CONCERNING THE
          SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON BEHALF OF OVERCLOCK LABS. WE DO NOT
          ENDORSE, GUARANTEE, OR ASSUME ANY LIABILITY OR RESPONSIBILITY FOR ANY CONTENT, ADVERTISEMENTS, OFFERS, STATEMENTS, OR ACTIONS BY ANY THIRD PARTY
          EITHER REGARDING THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE PROTOCOL, OR ANY PRODUCT, SERVICE OR OTHER ITEM PROVIDED BY OR ON BEHALF OF OVERCLOCK
          LABS. THE FOREGOING DOES NOT AFFECT ANY WARRANTIES THAT CANNOT BE EXCLUDED OR LIMITED UNDER APPLICABLE LAW.
        </p>
        <h2 className="mb-2 text-xl">19. Indemnification</h2>
        <p className="mb-4">
          You agree to defend, indemnify, and hold harmless Overclock Labs, its affiliates, licensors, service providers, and their respective officers,
          directors, employees, contractors, agents, licensors, suppliers, successors, and assigns from and against any claims, liabilities, damages, judgments,
          awards, losses, costs, expenses, or fees (including reasonable attorneys&apos; fees) arising out of or relating to: (a) your violation of these Terms;
          (b) your use of Services, including, but not limited to, your interactions with the Platform or other services or features accessible on or through
          the Services; (c) use of or reliance on the Platform&apos;s content, the Services, and/or services or products other than as expressly authorized in
          these Terms; (d) your use of or reliance on any information obtained from the Services, and/or (e) any third party&apos;s access or use of the
          Services with or without your assistance, using any device, account, profile, Payment Card, or other mechanism that you own or control.
        </p>
        <h2 className="mb-2 text-xl">20. LIMITATION OF LIABILITY; DISCLAIMER OF DAMAGES</h2>
        <p className="mb-4 font-bold">
          TO THE FULLEST EXTENT PROVIDED BY LAW, IN NO EVENT WILL OVERCLOCK LABS, ITS AFFILIATES, SERVICE PROVIDERS, OR ANY OF THEIR RESPECTIVE OFFICERS,
          DIRECTORS, AGENTS, JOINT VENTURERS, EMPLOYEES, OR REPRESENTATIVES BE LIABLE TO YOU OR ANY THIRD PARTY FOR ANY INDIRECT, SPECIAL, INCIDENTAL,
          CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES, OR ANY DAMAGES FOR LOST PROFITS, LOST REVENUES, LOST BUSINESS OPPORTUNITIES, LOSS OF DATA, LOSS OF
          GOODWILL, OR THE COST OF SUBSTITUTE SERVICES, ARISING OUT OF OR IN CONNECTION WITH THESE TERMS, THE SERVICES, THE OVERCLOCK LABS MATERIALS, THE
          PROTOCOL, OR ANY PRODUCT, SERVICE, OR OTHER ITEM PROVIDED BY OR ON BEHALF OF OVERCLOCK LABS, WHETHER BASED ON CONTRACT, TORT, STRICT LIABILITY, OR ANY
          OTHER LEGAL THEORY, EVEN IF OVERCLOCK LABS HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.
        </p>
        <p className="mb-4 font-bold">
          TO THE FULLEST EXTENT PROVIDED BY LAW, IN NO EVENT WILL THE AGGREGATE LIABILITY OF OVERCLOCK LABS, ITS SUBSIDIARIES, AFFILIATES, LICENSORS, SERVICE
          PROVIDERS, AND THEIR RESPECTIVE EMPLOYEES, AGENTS, OFFICERS, AND DIRECTORS, TO ANY PARTY (REGARDLESS OF THE FORM OF ACTION, WHETHER IN CONTRACT, TORT,
          OR OTHERWISE) EXCEED THE GREATER OF $100 OR THE AMOUNT YOU HAVE PAID DIRECTLY TO OVERCLOCK LABS FOR THE APPLICABLE SERVICES IN THE LAST SIX MONTHS OUT
          OF WHICH LIABILITY AROSE. THE FOREGOING DOES NOT AFFECT ANY LIABILITY THAT CANNOT BE EXCLUDED OR LIMITED UNDER APPLICABLE LAW.
        </p>
        <h2 className="mb-2 text-xl">21. Dispute Resolution, Waiver of Class Action, and Mandatory Arbitration</h2>
        <p className="mb-4">
          Please read this section carefully because it waives any right to participate in any class action or other representative action or proceeding. This
          section requires you to arbitrate certain disputes and limits the ways in which you can seek relief, including by precluding you from suing in court
          or having a jury trial.
        </p>
        <h3 className="mb-2 text-lg">21.1 Waiver of Class Actions and Right to Jury Trial</h3>
        <p className="mb-4">
          To the extent permissible by law, any claim, controversy, or dispute arising out of or related to this Agreement, or any products or services provided
          in connection with the Services (each a &quot;Dispute&quot;) must be brought in your individual capacity, and not as a plaintiff or class member in
          any putative class, collective action, or representative proceeding (collectively, a &quot;Class Action Waiver&quot;). The arbitrator may not
          consolidate more than one person&apos;s claims or engage in any arbitration on behalf of a class. You agree that, by entering into this agreement, you
          are waiving the right to a trial by jury and the right to participate in a class action.
        </p>
        <h3 className="mb-2 text-lg">21.2 Informal Resolution</h3>
        <p className="mb-4">
          Before filing a claim against Overclock Labs, you agree to try to resolve the Dispute by first emailing{" "}
          <Link href="mailto:legal@ovrclk.com" target="_blank" rel="noopener noreferrer">
            legal@ovrclk.com
          </Link>{" "}
          with a description of your claim and proof of your relationship with Overclock Labs. If we can&apos;t resolve the Dispute within sixty days of our
          receipt of your first email, you or Overclock Labs may then submit the Dispute to binding arbitration as provided herein.
        </p>
        <h3 className="mb-2 text-lg">21.3 Arbitration Agreement</h3>
        <p className="mb-4">
          With only limited exceptions as described in Section 21.7, all Disputes between you and Overclock Labs must be resolved by final and binding
          arbitration.
        </p>
        <p className="mb-4 font-bold">
          BY AGREEING TO BINDING ARBITRATION, YOU AND OVERCLOCK LABS EXPRESSLY WAIVE THE RIGHT TO FORMAL COURT PROCEEDINGS INCLUDING WITHOUT LIMITATION TRIAL BY
          JURY AND CLASS ACTION.
        </p>
        <p className="mb-4">
          This Agreement affects interstate commerce, and the enforceability of this Section 21 will be substantively and procedurally governed by the Federal
          Arbitration Act, 9 U.S.C. § 1, et seq. (&quot;FAA&quot;).
        </p>
        <h3 className="mb-2 text-lg">21.4 Conducting Arbitration</h3>
        <p className="mb-4">
          The arbitration shall be administered by the American Arbitration Association (&quot;AAA&quot;) under its Consumer Arbitration Rules if you are an
          individual using the Services primarily for personal, family, or household purposes, and otherwise under its Commercial Arbitration Rules, each as
          then in effect. If you are located outside the United States, the arbitration shall instead be administered by the AAA&apos;s International Centre for
          Dispute Resolution under its International Arbitration Rules. These rules (the &quot;Arbitration Rules&quot;) are available at{" "}
          <Link href="https://www.adr.org" target="_blank" rel="noopener noreferrer">
            www.adr.org
          </Link>
          . The binding arbitration shall be administered in New York, New York by the AAA under the Arbitration Rules, and judgment upon the award rendered by
          the arbitrator may be entered in any court having jurisdiction. These Terms shall govern any conflict between the Arbitration Rules and these Terms.
          Payment of filing, administration, and arbitrator fees will be governed by the Arbitration Rules. A single arbitrator shall preside, and proceedings
          shall be conducted remotely to the maximum extent possible. Both parties shall seek to agree upon the arbitrator within fourteen (14) days of the
          request for arbitration, and if no such agreement is reached, the AAA shall appoint the arbitrator within seven (7) days thereafter, or as soon as is
          practicable and in accordance with AAA&apos;s usual procedures concerning the appointment of arbitrators. If available, an arbitrator with experience
          in the field of software enterprise will be selected. Each party shall pay its own expenses in such arbitration, including its attorneys&apos; fees,
          subject to reapportionment by the arbitrator in a final award. Initial filing fees shall be paid by the party that initiates the arbitration. The
          language of the arbitration shall be English. If any proceeding is brought for the enforcement of these Terms, then the successful or prevailing party
          shall be entitled to recover reasonable attorneys&apos; fees and other costs incurred in such proceeding in addition to any other relief to which it
          may be entitled. Any interim or provisional relief that would be available from a court of law shall be available in accordance with the rules of AAA,
          however, nothing in these Terms shall preclude the parties from obtaining preliminary injunctive relief in a court of competent jurisdiction located
          in New York, New York if necessary to prevent irreparable harm pending the conclusion of any arbitration. The award of the arbitrator shall be
          accompanied by a reasoned opinion. The final arbitration award may be confirmed in a state or federal court located in New York, New York and the
          parties agree to waive any claim of improper venue or forum non conveniens. The parties expressly agree that any arbitration demand, service of
          process, notice of motion or other legal documents in connection with any arbitration or enforcement proceedings may be served either by first class
          mail, postage prepaid, or by overnight courier service (e.g., FedEx or DHL), addressed to a party at its address for notice, and that such mailing
          shall be deemed good and sufficient service. The parties expressly agree that, with the exception of an arbitration demand or service of process, they
          shall accept motions or other legal documents in connection with any arbitration or enforcement proceedings by email to their address indicated for
          notice, or to their legal counsel, if represented by counsel. Except as may be required by law, neither a party nor an arbitrator may disclose the
          existence, content, or results of any arbitration hereunder without the prior written consent of both parties.
        </p>
        <h3 className="mb-2 text-lg">21.5 Confidentiality</h3>
        <p className="mb-4">
          Overclock Labs, the arbitrator, and you, will each maintain the confidentiality of any arbitration proceedings, judgments, and awards including
          information gathered and produced during the arbitration.
        </p>
        <h3 className="mb-2 text-lg">21.6 Arbitration Time for Filing</h3>
        <p className="mb-4">
          Any arbitration must be commenced by filing a demand for arbitration within one year after the date the party asserting the claim first knows or
          reasonably should know of the act, omission or default giving rise to the claim. If applicable law prohibits a one year limitation period for
          asserting claims, any claim must be asserted within the shortest time period permitted by applicable law. If a claim is not filed within such period,
          the Dispute is permanently barred.
        </p>
        <h3 className="mb-2 text-lg">21.7 Excepted Claims</h3>
        <p className="mb-4">
          Notwithstanding this Section 21, you and Overclock Labs may bring an individual small claims action in any small claims court of competent
          jurisdiction, or seek only a temporary restraining order or injunction for alleged breach of confidentiality obligations or alleged infringement or
          misappropriation of intellectual property in any court having jurisdiction provided that, in each case, the action is brought as an individual action
          and not on a class or representative basis.
        </p>
        <h3 className="mb-2 text-lg">21.8 Severability</h3>
        <p className="mb-4">
          If any portion of this Section 21 is found to be unenforceable or unlawful for any reason, the unenforceable or unlawful provision shall be severed
          from these Terms and such severance of the provision(s) shall have no impact whatsoever on the remainder of this Section 21. Further, to the extent
          that any claims must therefore proceed on a class, collective, consolidated, or representative basis, such claims must be litigated in a civil court
          of competent jurisdiction and not in arbitration, and the parties agree that litigation of those claims shall be stayed pending the outcome of any
          individual claims in arbitration. Lastly, if any provision in this Section 21 is found to prohibit an individual claim seeking public injunctive
          relief, such provision shall have no effect to the extent relief is allowed to be sought outside of arbitration. The remainder of this Section 21
          shall remain in full force and effect.
        </p>
        <h3 className="mb-2 text-lg">21.9 Modification</h3>
        <p className="mb-4">
          Notwithstanding any term or provision in this Agreement to the contrary, you and Overclock Labs agree that if Overclock Labs makes any future material
          change to this Section 21, Overclock Labs will notify you in accordance with Section 23. Your continued use of the Services including the acceptance
          of products and services offered on the Platform after such changes take effect constitutes your acceptance of any such changes.
        </p>
        <h2 className="mb-2 text-xl">22. Governing Law</h2>
        <p className="mb-4">
          This Agreement shall be governed by, and construed and enforced in accordance with the laws of Texas, without regard to conflict of law rules or
          principles that would cause the application of the laws of any other jurisdiction. You agree that Overclock Labs may initiate a proceeding relating to
          the enforceability or validity of Overclock Labs&apos; intellectual property rights in any court of competent jurisdiction. With respect to any other
          proceeding not subject to arbitration under this Agreement, the federal and state courts located in Texas will have exclusive jurisdiction. You waive
          any objection to venue in any such courts.
        </p>
        <h2 className="mb-2 text-xl">23. Amendments to this Agreement</h2>
        <p className="mb-4">
          Overclock Labs reserves the right to amend this Agreement and/or policies that govern the Services from time to time and in our sole discretion. We
          will post any changes on the Platform and update the &quot;Last updated&quot; date above. If we make a material change, we will notify you by email or
          through the Platform before the change takes effect. Other changes take effect when posted. Notwithstanding the foregoing, we will notify you by email
          or through the Platform of any changes to Section 21 at least ten (10) days before the change takes effect. By continuing to use the Services after
          any changes take effect, you agree to be bound by those changes. If you do not agree to the changes, you may stop using the Services.
        </p>
        <h2 className="mb-2 text-xl">24. Miscellaneous Terms</h2>
        <h3 className="mb-2 text-lg">24.1 Assignment</h3>
        <p className="mb-4">
          These Terms, and any other document, material, or information referenced herein is particular to you and any attempt that you make to assign, novate,
          or transfer your rights, interests, liabilities, and/or obligations is null and void, unless you have received Overclock Labs&apos; prior written
          consent. Overclock Labs reserves the right to assign our rights without restriction, including without limitation to any of Overclock Labs&apos;
          affiliates or subsidiaries, or to any successor in interest of any business associated with the Services. Subject to the foregoing, these Terms will
          bind and inure to the benefit of the parties and their successors and permitted assigns.
        </p>
        <h3 className="mb-2 text-lg">24.2 Termination &amp; Survival</h3>
        <p className="mb-4">
          Suspension and termination of your account and your access to the Services are governed by Section 9. All sections of this Agreement that by their
          nature should survive termination shall survive termination.
        </p>
        <h3 className="mb-2 text-lg">24.3 Nonwaiver of Rights</h3>
        <p className="mb-4">
          Overclock Labs&apos; failure or delay in exercising any right, power, or privilege under these Terms shall not operate as a waiver thereof.
        </p>
        <h3 className="mb-2 text-lg">24.4 Severability</h3>
        <p className="mb-4">
          If any provision of this Agreement shall be determined to be invalid or unenforceable under any rule, law, or regulation, or any governmental agency
          whether local, state, or federal, such provision shall be interpreted to accomplish the objectives of the provision to the greatest extent possible
          under any applicable law, and the validity or enforceability of any other provision of the Terms shall not be affected.
        </p>
        <h3 className="mb-2 text-lg">24.5 Force Majeure</h3>
        <p className="mb-4">
          You acknowledge and consent that the Services are provided by us according to our current technological capability and other business conditions.
          While we have made every effort to ensure continuity and security of the Services, we are unable to completely foresee and hedge against all legal,
          technological, and other risks.
        </p>
        <p className="mb-4">
          Overclock Labs shall not be held liable for delays, failure in performance, or interruption of Services that result directly or indirectly from any
          cause or condition beyond our reasonable control. Such instances include: (a) acts of God such as earthquakes, fires, cyclones, explosions, typhoons,
          monsoons, landslides, lightning, storms, tempests, pandemics, droughts or meteors; (b) acts of war, whether declared or undeclared, including
          invasion, act of a foreign enemy, hostilities between nations, civil insurrection, or militarily usurped power; and acts of terrorism; (c) civil
          disorder, such as acts of a public enemy, malicious damage, terrorism, sabotage, or civil unrest; (d) embargoes or sanctions (such as confiscation,
          nationalization, requisition, expropriation, prohibition, restraint or damage to property by or under the order of any government or governmental
          authority); (e) unnatural disasters, such as ionizing radiation or contamination by radioactivity from any nuclear waste or from combustion of nuclear
          fuel; (f) labor disputes, including strikes, blockades, lock-outs, or other industrial disputes; (g) failure of telecommunication outlets, including
          the internet, communications networks and facilities, or other infrastructure, systems, operations or of equipment relevant to the provision or use of
          the Services; (h) data breaches or data-processing failure or incomplete processing; and/or (i) changes in laws or regulations that may materially
          affect blockchain technology or cloud computing services (collectively, &quot;Force Majeure Events&quot;).
        </p>
        <h3 className="mb-2 text-lg">24.6 Notice</h3>
        <p className="mb-4">
          Any notices or other communications provided by us under these Terms including those regarding modifications to these Terms will be posted online, in
          the Services, or through other electronic communication. You agree and consent to receive electronically all communications, agreements, documents,
          notices, and disclosures that we provide in connection with your use of the Services.
        </p>
        <h3 className="mb-2 text-lg">24.7 Privacy</h3>
        <p className="mb-4">
          To understand how Overclock Labs collects, uses, and shares information about you, please review our{" "}
          <Link href={UrlService.privacyPolicy()}>Privacy Policy</Link>.
        </p>
        <h3 className="mb-2 text-lg">24.8 Third Party Beneficiaries</h3>
        <p className="mb-4">
          Nothing in this Agreement, expressed or implied, is intended to confer upon any person, other than the parties and their successors and permitted
          assigns, any of the rights hereunder.
        </p>
        <h3 className="mb-2 text-lg">24.9 Entire Agreement</h3>
        <p className="mb-4">
          These Terms and every other term or provision applicable to you, including any document incorporated by reference herein, constitute the entire
          agreement and understanding between you and Overclock Labs as to the subject matter hereof, and supersede any and all prior discussions, agreements,
          and understandings of any kind (including any prior versions of these Terms). Unless otherwise specifically stated, these Terms govern and control any
          conflict between these Terms and any other agreement you may have with Overclock Labs, except that your use of Akash Console Air is governed by the
          Akash Console Air Terms of Service, and in the event of any conflict between the two, the terms for the product you are using at the time govern.
        </p>
        <h3 className="mb-2 text-lg">24.10 Translation</h3>
        <p className="mb-4">
          These Terms are set forth in the English language and all communications including any notices or information being transmitted shall be in English.
          In the event that these Terms or any part of it is translated (for any proceedings, for your convenience, or otherwise) into any other language, the
          English language text of these Terms shall prevail.
        </p>
      </div>
    </Layout>
  );
}

export default definePublicPage(TermsOfService);
