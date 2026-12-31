/**
 * Settings -> Privacy: whether OMA may send anonymous usage data. The same file as on a server (`.oma/analytics.json`) and the same code,
 * so the Console asks for it through the host service, and the agents read it at each event.
 *
 * On a server it is on from the start, and the terminal says so. This app has no such notice, so here it is off until the person
 * turns it on.
 */
import { analyticsMark, analyticsStatus, readAnalyticsSetting, setAnalyticsEnabled, setAnalyticsEnvironment, type AnalyticsControl } from '../../oma-cli/src/product-analytics';

const setting = async (oma: string) => readAnalyticsSetting(oma) ?? setAnalyticsEnabled(oma, false);

export const analyticsChoice = (oma: string): AnalyticsControl => ({
  status: async () => analyticsStatus(await setting(oma), false),
  set: async enabled => analyticsStatus(await setAnalyticsEnabled(oma, enabled), false),
});

/**
 * A start from the source and a test build are the OMA team's own, so their usage data must not count as somebody's use. The app says
 * which it is with OMA_ANALYTICS, and the mark is saved in the same file as on a server, where the agents find it too.
 */
export async function markUsageData(oma: string, desktop: Record<string, string>) {
  const mark = analyticsMark(desktop.OMA_ANALYTICS);
  if (!mark) return;
  await setting(oma); // Off, when this is the first start.
  await setAnalyticsEnvironment(oma, mark);
}
