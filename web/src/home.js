import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import "./connect.js";
import deployment from "./deployment.json" with { type: "json" };

const { contract, explorer } = deployment;
if (explorer) Object.assign(document.getElementById("contract"), { href: `${explorer}/contract/${contract}`, hidden: false });
