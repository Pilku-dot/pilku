// The account a visitor uses here: a test account saved in this browser, or the Varial wallet.
import { account, wallet } from "./chain.js";
import { $ } from "./page.js";

const CHOICE = "pilku-account";
const short = (address) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const open = { test: () => account("me", localStorage), wallet };
export const describe = async (party) => `${short(party.address)}, with ${Math.floor(await party.balance()).toLocaleString("en")} test XLM.`;

/** Calls `use` with the account, now if the visitor chose one before, or after a click. */
export function connect(use, fail, wait) {
  const go = async (kind) => {
    wait();
    for (const id of ["test", "wallet"]) $(id).disabled = true;
    try {
      const party = await open[kind]();
      localStorage.setItem(CHOICE, kind);
      $("connect").hidden = true;
      await use(party);
    } catch (error) {
      $("connect").hidden = false;
      fail(error);
    } finally {
      for (const id of ["test", "wallet"]) $(id).disabled = false;
    }
  };
  $("test").onclick = () => go("test");
  $("wallet").onclick = () => go("wallet");
  for (const id of ["test", "wallet"]) $(id).disabled = false;
  const before = localStorage.getItem(CHOICE);
  if (before in open) go(before);
}
