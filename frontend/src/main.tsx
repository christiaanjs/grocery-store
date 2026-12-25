import { render } from "preact";
import { App } from "./App.tsx";
import "./style.css";

render(<App />, document.getElementById("app")!);

// Not in dev, where cached files would hide edits.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}
