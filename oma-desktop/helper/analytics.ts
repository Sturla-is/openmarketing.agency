/**
 * Settings -> Privacy: whether OMA may send anonymous usage data. The same file as on a server (`.oma/analytics.json`) and the same code,
 * so the Console asks for it through the host service, and the agents read it at each event.
 *
 * On a server it is on from the start, and the terminal says so. This app has no such notice, so here it is off until the person
 * turns it on.
 */
import { readAnalyticsSetting, setAnalyticsEnabled, type AnalyticsControl } from '../../oma-cli/src/product-analytics';

export const analyticsChoice = (oma: string): AnalyticsControl => ({
  status: async () => readAnalyticsSetting(oma) ?? setAnalyticsEnabled(oma, false),
  set: enabled => setAnalyticsEnabled(oma, enabled),
});
