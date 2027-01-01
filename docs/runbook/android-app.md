# Android app

The app is in `apps/mobile`. It uses React Native with Expo. It needs Android 7 or newer.

The app shows your mail, searches it, opens the text of one message, sets stars, marks new mail as seen and asks for a check. You add and change accounts only on the web page.

## Before you connect a phone

1. Start the [BFF](../api/devices.md#the-bff) and put an HTTPS proxy before it.
2. Set `PHONE_URL` for the API to the public address of the BFF. See [configuration.md](../configuration.md).

## Connect a phone

1. Install the app.
2. Open the InboxRove web page on your computer. Select "Phones".
3. Select "Connect a phone".
4. Open the app. Select "Scan the code".
5. Point the camera at the code.

If you lose the phone, open "Phones" on the web page and select "Block".

## What the phone keeps

- The secret key is in the Android Keystore. This is the protected storage of Android. No app can read the key.
- The app keeps the address of the server and the ID of the phone.
- The app keeps no mail. When you close it, the messages disappear from its memory.
- The Android backup does not include the app.

The app reads the QR code by itself, with the library ZXing. It uses no service of Google.

## Build the APK

An APK is the file that installs an Android app. The workflow "Android" on GitHub builds it after each change of the app.

To build it on a computer, you need Java 17 and the Android SDK:

1. Run `pnpm install --frozen-lockfile`.
2. Run `pnpm build`.
3. Run `pnpm --filter @inboxrove/mobile prebuild:android`. It makes the folder `apps/mobile/android`. Git ignores this folder.
4. In `apps/mobile/android`, run `./gradlew assembleRelease`.

**Attention:** this APK has the public test key of React Native. Everybody has this key. Use this file only for tests. An APK for daily use needs your own key.

## Tests

- `pnpm test` includes the request signature, the clock correction and the QR code text.
- `pnpm test:e2e` opens the app in a browser with the size of a phone. It uses the real API, the worker and the BFF. Only the key and the camera are different there (`src/phone.web.ts`).
- No automatic test uses the Kotlin code in `modules/phone`. After a change of this code, connect a real phone.
