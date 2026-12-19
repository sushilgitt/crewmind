/*
 * The Mac app is a device too,
 *
 * Web Push needs the browser's own push service, and Electron has none. So
 * while the app runs, what the worker would have pushed to this person —
 * decided exactly as a push is: quiet hours, a direct message's ten
 * seconds, nothing already read, nothing its reader can no longer see — is
 * said on their own socket as `push`, and the app draws it through the
 * system. The worker takes only notifications for somebody with a device
 * (`due_notifications`), so the app registers one: kind `desktop`, no keys,
 * its endpoint `desktop:<device>`, the device its session is on. That is
 * one row per Mac, replaced when it registers again, and taken by the
 * clear-out when that Mac is signed in nowhere (migration 186).
 */
alter table push_subscription drop constraint push_subscription_kind_check;
alter table push_subscription add constraint push_subscription_kind_check
  check (kind in ('web', 'apns', 'fcm', 'desktop'));
