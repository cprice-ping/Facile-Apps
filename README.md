# Facile Apps

Apps used by [Facile](https://facile.pingidentity.cloud)

## PF Widget

A couple of pages that show the PingFed Widget working in Redirected (`/widget/redirect`) and Redirectless (`/widget/redirectless`) modes.

## PingOne Protect

App to simulate a Bot calling into PingFederate.

Puppeteer is invoked server-side to hit the PF Login page. If the PingOne Protect Captcha Provider is enabled on the HTML Form Adapter, you can see if the injection was successful.

## Pod Log Viewer

Kubernetes log viewer at `/logs` — lists the pods in the app's own namespace and lets you view or live-follow the logs of any container.

It authenticates to the Kubernetes API with its dedicated ServiceAccount token (`<release>-facile-apps`), so RBAC comes from the `ping-facile` chart itself (read-only `pods get/list` + `pods/log get`) — no extra deployment steps once the chart is at 0.6.17+. Without it the API returns a 403.
