"use client";
import { useQRCode } from "next-qrcode";

import { customColors } from "@/lib/colors";

export function AddressQrCode({ address }: { address: string }) {
  const { Canvas } = useQRCode();

  return (
    <Canvas
      text={address}
      options={{ type: "image/jpeg", quality: 0.3, margin: 2, scale: 4, width: 175, color: { dark: customColors.akashRed, light: customColors.black } }}
    />
  );
}
