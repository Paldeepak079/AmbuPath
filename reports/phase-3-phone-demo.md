# AmbuPath phone demo

**21 December 2026** · Android Chrome · One opted-in test phone

The tester saw a notification with Chrome in front, with Chrome in the background and with the test tab closed. The first attempt exposed an important setup detail. Android logged the notification at Default importance, but the tester saw no banner. All three visible checks passed after the test site’s channel was changed to High.

## 90-second walkthrough

Before presenting, run the [Android test setup](../README.md#test-web-push-on-an-android-phone). Keep the test phone online, check the site’s pop-up setting and confirm that `status` reports one subscription. Prepare the [vehicle simulation](../README.md#test-vehicle-alerts-on-the-map) in a separate development workspace with simulation fixtures. The phone test server has no staff accounts.

| Time | Show | Explain |
|---|---|---|
| 0–25 s | Press **Reset**, then **Alert Vehicles Ahead** on the map. | Seven simulated drivers surround the ambulance. A and B qualify. Select D to show why an oncoming driver was excluded. |
| 25–40 s | Send again without replaying. | The two prior recipients are suppressed. The simulator shows who qualifies without sending anything to a phone. |
| 40–65 s | Put Chrome in the background on the phone and enter `background` in the phone-test terminal. | The device receives a clearly marked test through Web Push. Show the actual banner alongside the provider response. |
| 65–90 s | Close the test tab and enter `closed`. | A subscribed browser can receive a push after the tab closes. Real alert selection still needs a live driver presence. |

Use a stationary test device. If a banner does not appear, report what the phone actually displayed. A provider response alone cannot confirm display.

## Observed results

| Check | Provider | Android and tester |
|---|---|---|
| Foreground, Default importance | Accepted | Notification history entry. No banner seen. |
| Foreground, High importance | Accepted | Active Android notification. Tester confirmed pop-up. |
| Background, High importance | Accepted | Chrome was behind the Home screen. Tester confirmed pop-up. |
| Tab closed, High importance | Accepted | USB forwarding removed and zero active connections to the test app. Tester confirmed pop-up. |

The test used the real registration endpoint, encrypted subscription storage, VAPID sender, Chrome push provider and service worker. The terminal selected one consenting test subscription directly. It needed no live incident or driver coordinates.

**Scope.** These results demonstrate transport and display on one internet-connected phone. Automatic A1 targeting still uses live peers. A driver already absent from that set cannot qualify for a new alert. No test covered loss of internet, force-stopped Chrome, long-term background reliability, iOS or an in-car display.

The test server, temporary databases, test keys and USB forwarding were removed after the run. The app’s default Web Push setting remains off.
