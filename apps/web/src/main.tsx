import { render } from "solid-js/web";
import { App } from "./App";
import "./styles/app.css";

const rootElement = document.getElementById("root");
if (rootElement) {
  render(() => <App />, rootElement);
}
