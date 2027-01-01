import { requireNativeModule } from "expo";

/** The functions of Android that the app needs. All binary values are in base64url. */
export interface Phone {
  /** Makes a new key instead of the old one, and returns the public key. */
  createKey(): Promise<string>;
  deleteKey(): Promise<void>;
  sign(text: string): Promise<string>;
  sha256(text: string): Promise<string>;
  randomText(): Promise<string>;
  readConnection(): Promise<string | null>;
  saveConnection(value: string | null): Promise<void>;
  /** Returns the text of a QR code, or null when the owner closes the camera. */
  scan(): Promise<string | null>;
}

export const phone: Phone = requireNativeModule<Phone>("InboxRovePhone");
