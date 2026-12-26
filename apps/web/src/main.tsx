import { render } from "solid-js/web";
import { App } from "./App";
import "./styles/app.css";
import "./styles/widgets.css";

const rootElement = document.getElementById("root");
if (rootElement) {
  render(() => <App />, rootElement);
}
