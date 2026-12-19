import React, { type FC } from "react";
import { NextSeo } from "next-seo";

import { AccountBalanceOverview } from "@src/components/billing-usage/AccountBalanceOverview/AccountBalanceOverview";
import { AddToBalanceButton } from "@src/components/billing-usage/AddToBalanceButton/AddToBalanceButton";
import { AutoRechargeRow } from "@src/components/billing-usage/AutoRechargeRow/AutoRechargeRow";
import { BillingActionsProvider } from "@src/components/billing-usage/BillingActionsProvider/BillingActionsProvider";
import { BillingContainer } from "@src/components/billing-usage/BillingContainer/BillingContainer";
import { BillingDetailsView } from "@src/components/billing-usage/BillingDetails/BillingDetailsView";
import { BillingView } from "@src/components/billing-usage/BillingView/BillingView";
import { PaymentMethodsContainer } from "@src/components/billing-usage/PaymentMethodsContainer/PaymentMethodsContainer";
import { PaymentMethodsView } from "@src/components/billing-usage/PaymentMethodsView/PaymentMethodsView";
import { TrialStatusPanel } from "@src/components/billing-usage/TrialStatusPanel/TrialStatusPanel";
import { useBillingBackgroundLoading } from "@src/components/billing-usage/useBillingBackgroundLoading";
import Layout from "@src/components/layout/Layout";
import { SettingsLayout } from "@src/components/layout/SettingsLayout/SettingsLayout";
import { ReservationInvoicesView } from "@src/components/reservations/ReservationInvoicesView";
import { useSkipOnboardingOnVisit } from "@src/hooks/useSkipOnboardingOnVisit";

export const BillingPage: FC = () => {
  const isBackgroundLoading = useBillingBackgroundLoading();
  useSkipOnboardingOnVisit("billing");

  return (
    <Layout background="dots" isLoading={isBackgroundLoading} disableContainer containerClassName="flex h-full flex-col justify-between">
      <NextSeo title="Billing" />
      <SettingsLayout title="Billing" description="Manage your balance, payment methods, and payment history." headerActions={<AddToBalanceButton />}>
        <TrialStatusPanel />
        <ReservationInvoicesView />
        <BillingActionsProvider>
          <AccountBalanceOverview footerAction={<AutoRechargeRow />} />
          <PaymentMethodsContainer>{props => <PaymentMethodsView {...props} />}</PaymentMethodsContainer>
          <BillingDetailsView />
          <BillingContainer>{props => <BillingView {...props} />}</BillingContainer>
        </BillingActionsProvider>
      </SettingsLayout>
    </Layout>
  );
};
