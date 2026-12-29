# Sign in with Google

With this function, a Gmail account needs no app password. You sign in on the page of Google, and Google gives InboxRove a key for reading. This method has the name OAuth2.

You must register InboxRove at Google one time. The registration is yours: InboxRove has no common one. All your Gmail and Google Workspace accounts can use the same registration.

InboxRove asks for one permission, `gmail.readonly`. It cannot send, change or delete mail. Google also permits full messages and attachments with it, but the sync asks only for headers, labels and the short text preview. InboxRove reads the full text of a message only when you open it. It never reads attachments. The key in InboxRove is encrypted. Keep `vault.key` secret, because a person with the key and the database can read your mail.

## Choose the type

| Type       | Use it when                                                      | Limits                                                                                     |
| ---------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `Internal` | All accounts are in one Google Workspace organization.           | Accounts outside the organization cannot sign in.                                          |
| `External` | You have personal Gmail accounts, or more than one organization. | Google shows the warning "Google hasn't verified this app". At most 100 users can sign in. |

**For `External`, set the status to "In production".** With the status "Testing", Google ends each sign-in after 7 days. Source: [Google, Manage App Audience](https://support.google.com/cloud/answer/15549945?hl=en), checked 2026-12-26.

## Register InboxRove

The names on the pages of Google can change.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in.
2. Create a project with the name InboxRove.
3. Open "APIs & Services", then "Library". Find "Gmail API", and turn it on.
4. Open "Google Auth Platform". Enter the app name InboxRove and your mail address.
5. Under "Audience", choose `Internal` or `External`.
6. Only for `External`: under "Audience", select "Publish app". If Google does not permit it, read [Publish the app](#publish-the-app). You do not need to send the app for verification for your own accounts.
7. Under "Data access", add the scope `https://www.googleapis.com/auth/gmail.readonly`. Add no other scope.
8. Under "Clients", create a client of the type "Web application".
9. Under "Authorized redirect URIs", add `http://localhost:3000/api/accounts/oauth/gmail/callback`. If you open InboxRove at another address, use that address with the same path. It then needs `https`.
10. Copy the client ID and the client secret. The secret is like a password: do not send it to anybody, and do not put it in Git.

## Publish the app

Google can show "To publish your app, you must complete your configuration on the Branding page". Then open "Branding", and complete these fields:

- app name, user support email and developer contact email
- application home page and privacy policy link. Both pages must be public, and on a web domain that you own. `localhost` does not work.
- authorized domain: the domain of these two pages

Leave the logo empty. A logo can start a review by Google. Source: [Google, Manage App Branding](https://support.google.com/cloud/answer/15549049?hl=en), checked 2026-12-27.

You can use InboxRove before you publish. Leave the status "Testing", and add each Gmail address under "Audience", "Test users". Google then ends each sign-in after 7 days, and you must sign in again.

With `Internal`, you do not publish the app, and the limit of 7 days does not apply.

## Set up InboxRove

The API and the worker need the same three settings:

- `GMAIL_OAUTH_CLIENT_ID`
- `GMAIL_OAUTH_CLIENT_SECRET`, or `GMAIL_OAUTH_CLIENT_SECRET_FILE` with the path of a file
- `GMAIL_OAUTH_REDIRECT_URI`, with the same address as in step 9

For the [pilot installation](pilot.md):

1. Write only the client secret in the file `pilot-data/secrets/google-client-secret`.
2. Add these lines to `pilot-data/settings.env`:

   ```
   GMAIL_OAUTH_CLIENT_ID=your-client-id
   GMAIL_OAUTH_CLIENT_SECRET_FILE=/pilot/secrets/google-client-secret
   GMAIL_OAUTH_REDIRECT_URI=http://localhost:3000/api/accounts/oauth/gmail/callback
   ```

3. Run `docker compose up -d --wait`.

## Add an account

1. Open InboxRove at the same address as in the redirect URI. With `127.0.0.1` in place of `localhost`, the sign-in does not work.
2. Select "Add an account", then the provider "Gmail: sign in with Google".
3. Enter a name for the account, and select "Continue to Google".
4. Choose the Google account. If Google shows the warning, select "Advanced", then continue to InboxRove.
5. Permit the access. Google sends you back to InboxRove, and the first check starts.

The worker must run, because it gets the key from Google. The code of Google is valid only for some minutes.

If the account already exists in InboxRove with an app password, do not add it again. You would see each message two times. Change it instead.

## Change an account from an app password

This works only for accounts with the server `imap.gmail.com`, for Gmail and Google Workspace.

1. Open the accounts page.
2. On the account, select "Change to Google sign-in", then "Continue to Google".
3. Choose the same mail account at Google, and permit the access.
4. After the first check, delete the old app password on the page of your Google account.

If you do not finish the sign-in, the account continues with the app password. After the sign-in, InboxRove deletes the app password and reads the Inbox again. The old message list stays until this check is complete. No message counts as new after the change.

## After an update from the permission `gmail.metadata`

Older versions asked for `gmail.metadata`. Google gives no text preview with it.

1. At Google, add the new scope under "Data access" (step 7).
2. In InboxRove, the account shows "Sign-in refused". Select "Sign in with Google".
3. Permit the access. InboxRove reads the Inbox again, one time. No message counts as new.

## How it works

1. The API makes the address of the Google page. It has a signed value that is valid for one account, one sign-in and 10 minutes.
2. Google sends the browser back with a code. The API stores the code encrypted.
3. The worker changes the code into a refresh token (a key that stays valid) and stores it encrypted.
4. For each check, the worker gets an access token. This key is valid for about one hour, and it is never stored.

The API has no connection to the internet, so it never talks to Google itself.

## Stop the access

1. Disconnect the account in InboxRove. This deletes the key from InboxRove.
2. Open [your Google account connections](https://myaccount.google.com/connections), and remove InboxRove. InboxRove does not do this step for you.

## Problems

| Problem                                      | Action                                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| Google shows `redirect_uri_mismatch`         | The address in step 9 and `GMAIL_OAUTH_REDIRECT_URI` must be exactly the same.     |
| Google shows `org_internal`                  | The app is `Internal`, and the account is not in the organization. Use `External`. |
| The administrator blocks the app             | A Workspace administrator must permit the client ID.                               |
| "Google refused the request" in InboxRove    | Turn on the Gmail API (step 3). Check the client ID and the client secret.         |
| "Sign-in refused" after each 7 days          | Set the app to "In production". Then sign in again.                                |
| "Sign-in refused" directly after the sign-in | Sign in again, and leave the permission to view your mail on.                      |
| "The Google sign-in did not finish"          | The sign-in took more than 10 minutes, or you refused it. Try again.               |
