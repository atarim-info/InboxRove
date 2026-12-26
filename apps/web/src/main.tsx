import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

// The browser refuses `fetch` when it is called as a method of another object.
const browserFetch: typeof fetch = (input, init) => fetch(input, init);

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <App fetch={browserFetch} />
    </BrowserRouter>
  </StrictMode>,
);
