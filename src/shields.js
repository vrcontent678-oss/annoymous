'use strict';
// Ad and tracker blocking on top of Ghostery's engine (EasyList, EasyPrivacy, uBlock filters).
const fs = require('node:fs');
const path = require('node:path');
const { ElectronBlocker, fromElectronDetails } = require('@ghostery/adblocker-electron');
const { engineFile, userData } = require('./config');
const { parse, site } = require('./urls');

const updated = () => path.join(userData, 'engine.bin');
const WEEK = 7 * 864e5;

class Shields {
  constructor() {
    try {
      this.engine = ElectronBlocker.deserialize(fs.readFileSync(updated()));
      this.date = fs.statSync(updated()).mtimeMs;
    } catch {
      this.engine = ElectronBlocker.deserialize(fs.readFileSync(engineFile));
      this.date = 0;
    }
  }

  stale() { return Date.now() - this.date > WEEK; }

  async update(fetchImpl) {
    const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetchImpl);
    fs.writeFileSync(updated(), fresh.serialize());
    this.engine = fresh;
    this.date = Date.now();
  }

  // sourceUrl comes from the real frame, because the referrer can be hidden by the page.
  check(details, sourceUrl) {
    const request = fromElectronDetails({ ...details, referrer: sourceUrl || details.referrer });
    if (request.type === 'other') request.guessTypeOfRequest();
    return this.engine.match(request);
  }

  csp(details) { return this.engine.getCSPDirectives(fromElectronDetails(details)); }

  cosmetics(url, dom) {
    const hostname = parse(url)?.hostname || '';
    const { active, styles, scripts } = this.engine.getCosmeticsFilters({
      url, hostname, domain: site(url),
      classes: dom?.classes, hrefs: dom?.hrefs, ids: dom?.ids,
      getBaseRules: !dom, getInjectionRules: !dom, getRulesFromHostname: !dom,
      getExtendedRules: false, getRulesFromDOM: !!dom,
    });
    return active === false ? { styles: '', scripts: [] } : { styles, scripts };
  }
}

module.exports = { Shields };
