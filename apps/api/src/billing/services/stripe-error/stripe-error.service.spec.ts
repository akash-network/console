import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE, PAYMENT_IN_PROGRESS_ERROR_MESSAGE, StripeErrorService } from "./stripe-error.service";

// Helper function to create proper Stripe error objects
function createStripeError(type: string, props: any = {}): Stripe.errors.StripeError {
  const error = new Error(props.message || "Stripe error") as any;
  error.type = type;
  Object.assign(error, props);
  return error as Stripe.errors.StripeError;
}

describe(StripeErrorService.name, () => {
  describe("toAppError", () => {
    describe("coupon errors", () => {
      it("should handle 'No valid promotion code or coupon found with the provided code'", () => {
        const { service } = setup();
        const error = new Error("No valid promotion code or coupon found with the provided code");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "No valid promotion code or coupon found with the provided code");
      });

      it("should handle 'Promotion code is invalid or expired'", () => {
        const { service } = setup();
        const error = new Error("Promotion code is invalid or expired");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Promotion code is invalid or expired");
      });

      it("should handle 'Coupon is invalid or expired'", () => {
        const { service } = setup();
        const error = new Error("Coupon is invalid or expired");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Coupon is invalid or expired");
      });

      it("should handle 'This promotion code cannot be used'", () => {
        const { service } = setup();
        const error = new Error("This promotion code cannot be used");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "This promotion code cannot be used");
      });

      it("should handle 'Promotion code has already been used'", () => {
        const { service } = setup();
        const error = new Error("Promotion code has already been used");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Promotion code has already been used");
      });

      it("should handle 'Percentage-based coupons are not supported. Only fixed amount coupons are allowed.'", () => {
        const { service } = setup();
        const error = new Error("Percentage-based coupons are not supported. Only fixed amount coupons are allowed.");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Percentage-based coupons are not supported. Only fixed amount coupons are allowed.");
      });

      it("should handle 'Invalid coupon type. Only fixed amount coupons are supported.'", () => {
        const { service } = setup();
        const error = new Error("Invalid coupon type. Only fixed amount coupons are supported.");
        const result = service.toAppError(error, "coupon");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Invalid coupon type. Only fixed amount coupons are supported.");
      });
    });

    describe("payment errors", () => {
      it("should handle 'Final amount after discount must be at least $1'", () => {
        const { service } = setup();
        const error = new Error("Final amount after discount must be at least $1");
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Final amount after discount must be at least $1");
      });

      it("should handle 'Minimum payment amount is $20 (before any discounts)'", () => {
        const { service } = setup();
        const error = new Error("Minimum payment amount is $20 (before any discounts)");
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Minimum payment amount is $20 (before any discounts)");
      });

      it("should handle 'Payment method does not belong to the user'", () => {
        const { service } = setup();
        const error = new Error("Payment method does not belong to the user");
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 403);
        expect(result).toHaveProperty("message", "Payment method does not belong to the user");
      });

      it("should handle 'Payment not successful'", () => {
        const { service } = setup();
        const error = new Error("Payment not successful");
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Payment not successful");
      });

      it("should handle 'Coupon ID is required'", () => {
        const { service } = setup();
        const error = new Error("Coupon ID is required");
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Coupon ID is required");
      });

      it("maps the payment-in-progress message to a 409 with the payment_in_progress code", () => {
        const { service } = setup();
        const error = new Error(PAYMENT_IN_PROGRESS_ERROR_MESSAGE);
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 409);
        expect(result).toHaveProperty("message", PAYMENT_IN_PROGRESS_ERROR_MESSAGE);
        expect(result).toHaveProperty("errorCode", "payment_in_progress");
        expect(result).toHaveProperty("errorType", "payment_error");
      });

      it("returns the payment_in_progress code from getPaymentErrorCode", () => {
        const { service } = setup();

        const result = service.getPaymentErrorCode(new Error(PAYMENT_IN_PROGRESS_ERROR_MESSAGE));

        expect(result).toEqual({
          message: PAYMENT_IN_PROGRESS_ERROR_MESSAGE,
          code: "payment_in_progress",
          type: "payment_error"
        });
      });

      it("maps the idempotency-key-mismatch message to a 409 with the idempotency_key_mismatch code", () => {
        const { service } = setup();
        const error = new Error(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 409);
        expect(result).toHaveProperty("message", IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
        expect(result).toHaveProperty("errorCode", "idempotency_key_mismatch");
        expect(result).toHaveProperty("errorType", "payment_error");
      });

      it("returns the idempotency_key_mismatch code from getPaymentErrorCode", () => {
        const { service } = setup();

        const result = service.getPaymentErrorCode(new Error(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE));

        expect(result).toEqual({
          message: IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE,
          code: "idempotency_key_mismatch",
          type: "payment_error"
        });
      });
    });

    describe("Stripe errors", () => {
      it("should handle StripeCardError with card_declined", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          code: "card_declined",
          message: "Your card was declined",
          decline_code: "generic_decline"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card was declined");
      });

      it("should handle StripeCardError with expired_card", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          code: "expired_card",
          message: "Your card has expired",
          decline_code: "expired_card"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card has expired");
      });

      it("should handle StripeCardError with insufficient_funds", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          code: "insufficient_funds",
          message: "Your card has insufficient funds",
          decline_code: "insufficient_funds"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card has insufficient funds");
      });

      it("should handle StripeCardError with decline code override", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          code: "card_declined",
          message: "Your card was declined",
          decline_code: "insufficient_funds"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card has insufficient funds");
      });

      it.each([
        ["code incorrect_cvc", { code: "incorrect_cvc", decline_code: undefined }],
        ["code invalid_cvc", { code: "invalid_cvc", decline_code: undefined }],
        ["decline code incorrect_cvc", { code: "card_declined", decline_code: "incorrect_cvc" }],
        ["decline code invalid_cvc", { code: "card_declined", decline_code: "invalid_cvc" }]
      ])("names the security code in the error code for %s", (_, codes) => {
        const { service } = setup();

        const result = service.toAppError(createStripeError("StripeCardError", { message: "Your card's security code is incorrect.", ...codes }), "payment");

        expect(result).toMatchObject({ status: 402, errorCode: "incorrect_cvc" });
      });

      it("keeps the card details error code for an invalid card number", () => {
        const { service } = setup();

        const result = service.toAppError(createStripeError("StripeCardError", { message: "Invalid number", code: "invalid_number" }), "payment");

        expect(result).toMatchObject({ status: 402, errorCode: "invalid_card_info" });
      });

      it("should handle StripeCardError with unknown decline code", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          code: "card_declined",
          message: "Your card was declined",
          decline_code: "unknown_decline"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card was declined");
      });

      it("should handle StripeCardError with no code", () => {
        const { service } = setup();
        const error = createStripeError("StripeCardError", {
          message: "Your card was declined"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 402);
        expect(result).toHaveProperty("message", "Your card was declined");
      });

      it("should handle StripeInvalidRequestError with param", () => {
        const { service } = setup();
        const error = createStripeError("StripeInvalidRequestError", {
          message: "Invalid parameter: amount",
          param: "amount"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Invalid amount: Invalid parameter: amount");
      });

      it("should handle StripeInvalidRequestError without param", () => {
        const { service } = setup();
        const error = createStripeError("StripeInvalidRequestError", {
          message: "Invalid request"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Invalid request");
      });

      it("should handle StripeAPIError", () => {
        const { service } = setup();
        const error = createStripeError("StripeAPIError", {
          message: "An error occurred internally with Stripe's API"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 502);
        expect(result).toHaveProperty("message", "Payment service temporarily unavailable. Please try again later.");
      });

      it("should handle StripeConnectionError", () => {
        const { service } = setup();
        const error = createStripeError("StripeConnectionError", {
          message: "Some kind of error occurred during the HTTPS communication"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 503);
        expect(result).toHaveProperty("message", "Unable to connect to payment service. Please try again.");
      });

      it("should handle StripeAuthenticationError", () => {
        const { service } = setup();
        const error = createStripeError("StripeAuthenticationError", {
          message: "You probably used an incorrect API key"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 500);
        expect(result).toHaveProperty("message", "Payment service configuration error");
      });

      it("should handle StripeRateLimitError", () => {
        const { service } = setup();
        const error = createStripeError("StripeRateLimitError", {
          message: "Too many requests made to the API too quickly"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 429);
        expect(result).toHaveProperty("message", "Too many requests. Please try again later.");
      });

      it("should handle StripeIdempotencyError", () => {
        const { service } = setup();
        const error = createStripeError("StripeIdempotencyError", {
          message: "Idempotency key already used"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 409);
        expect(result).toHaveProperty("message", "This request conflicts with a previous request. Please try again with different parameters.");
        expect(result).toHaveProperty("errorCode", "idempotency_key_mismatch");
      });

      it("should handle StripePermissionError", () => {
        const { service } = setup();
        const error = createStripeError("StripePermissionError", {
          message: "Insufficient permissions"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 403);
        expect(result).toHaveProperty("message", "You don't have permission to perform this action.");
      });

      it("should handle StripeSignatureVerificationError", () => {
        const { service } = setup();
        const error = createStripeError("StripeSignatureVerificationError", {
          message: "Invalid signature"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 400);
        expect(result).toHaveProperty("message", "Invalid webhook signature. Please check your webhook configuration.");
      });

      it("should handle unknown Stripe error type", () => {
        const { service } = setup();
        const error = createStripeError("StripeUnknownError", {
          message: "Unknown error"
        });

        const result = service.toAppError(error, "payment");

        expect(result).toHaveProperty("status", 500);
        expect(result).toHaveProperty("message", "An unexpected error occurred");
      });
    });

    describe("non-Error objects", () => {
      it("should handle non-Error objects", () => {
        const { service } = setup();
        const error: unknown = "String error";

        const result = service.toAppError(error, "payment");

        expect(result).toBeInstanceOf(Error);
        expect(result.message).toBe("An unknown error occurred");
      });

      it("should handle null errors", () => {
        const { service } = setup();
        const error: unknown = null;

        const result = service.toAppError(error, "payment");

        expect(result).toBeInstanceOf(Error);
        expect(result.message).toBe("An unknown error occurred");
      });

      it("should handle undefined errors", () => {
        const { service } = setup();
        const error: unknown = undefined;

        const result = service.toAppError(error, "payment");

        expect(result).toBeInstanceOf(Error);
        expect(result.message).toBe("An unknown error occurred");
      });
    });

    describe("unknown errors", () => {
      it("should return original error for unknown errors", () => {
        const { service } = setup();
        const error = new Error("Unknown error message");

        const result = service.toAppError(error, "payment");

        expect(result).toBe(error);
      });

      it("should return original error for unknown coupon errors", () => {
        const { service } = setup();
        const error = new Error("Unknown coupon error");

        const result = service.toAppError(error, "coupon");

        expect(result).toBe(error);
      });
    });
  });

  describe("toCouponResponseError", () => {
    it("should handle known coupon errors", () => {
      const { service } = setup();
      const error = new Error("No valid promotion code or coupon found with the provided code");

      const result = service.toCouponResponseError(error);

      expect(result).toEqual({
        error: {
          message: "No valid promotion code or coupon found with the provided code",
          code: "invalid_coupon_code",
          type: "coupon_error"
        }
      });
    });

    it("should handle unknown coupon errors", () => {
      const { service } = setup();
      const error = new Error("Unknown coupon error");

      const result = service.toCouponResponseError(error);

      expect(result).toEqual({
        error: {
          message: "Failed to apply coupon. Please check the code and try again.",
          code: "unknown_coupon_error",
          type: "coupon_error"
        }
      });
    });

    it("should handle non-Error objects", () => {
      const { service } = setup();
      const error: unknown = "String error";

      const result = service.toCouponResponseError(error);

      expect(result).toEqual({
        error: {
          message: "Failed to apply coupon. Please check the code and try again.",
          code: "unknown_coupon_error",
          type: "coupon_error"
        }
      });
    });
  });

  describe("isKnownError", () => {
    it("should return true for known coupon errors", () => {
      const { service } = setup();
      const error = new Error("No valid promotion code or coupon found with the provided code");
      const result = service.isKnownError(error, "coupon");

      expect(result).toBe(true);
    });

    it("should return true for known payment errors", () => {
      const { service } = setup();
      const error = new Error("Payment method does not belong to the user");
      const result = service.isKnownError(error, "payment");

      expect(result).toBe(true);
    });

    it("should return true for Stripe errors", () => {
      const { service } = setup();
      const error = createStripeError("StripeCardError", {
        code: "card_declined",
        message: "Your card was declined"
      });

      const result = service.isKnownError(error, "payment");

      expect(result).toBe(true);
    });

    it("should return false for unknown errors", () => {
      const { service } = setup();
      const error = new Error("Unknown error message");
      const result = service.isKnownError(error, "payment");

      expect(result).toBe(false);
    });

    it("should return false for coupon errors when checking payment context", () => {
      const { service } = setup();
      const error = new Error("No valid promotion code or coupon found with the provided code");
      const result = service.isKnownError(error, "payment");

      expect(result).toBe(false);
    });

    it("should return false for non-Error objects", () => {
      const { service } = setup();
      const error: unknown = "String error";
      const result = service.isKnownError(error, "payment");

      expect(result).toBe(false);
    });

    it("should return false for null errors", () => {
      const { service } = setup();
      const error: unknown = null;
      const result = service.isKnownError(error, "payment");

      expect(result).toBe(false);
    });
  });
});

function setup() {
  const service = new StripeErrorService();

  return {
    service
  };
}
