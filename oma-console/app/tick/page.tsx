/** Where "Send to OMA" brings the code of a check the owner ticked on a site. The page holds nothing of its own. */

import type { Metadata } from "next";

import { EntryCard } from "@/components/shell/auth-layout";

import { TickArrival } from "./tick-arrival";
import "./tick.css";

export const metadata: Metadata = { title: "Your tick", referrer: "no-referrer" };

export default function TickPage() {
  return <EntryCard><TickArrival /></EntryCard>;
}
