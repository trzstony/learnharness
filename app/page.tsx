import { NewSession } from "@/components/new-session";
import { readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

export default function HomePage() {
	return <NewSession initialConfigured={slotsConfigured(readSettingsRecord()?.models)} />;
}
