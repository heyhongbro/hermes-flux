import type { I18nKey } from '../../../index.js';
import { chrome } from './chrome.js';
import { settings } from './settings.js';
import { gatewayDetails } from './gatewayDetails.js';
import { relayAccess } from './relayAccess.js';
import { slash } from './slash.js';
import { bot } from './bot.js';
import { conversation } from './conversation.js';
import { dock } from './dock.js';
import { inspector } from './inspector.js';
import { agents } from './agents.js';
import { gallery } from './gallery.js';
import { statusPod } from './statusPod.js';
import { mobile } from './mobile.js';
import { interactive } from './interactive.js';
import { automation } from './automation.js';
import { enKanban } from '../../kanban.js';

export const dict: Record<I18nKey, string> = {
  ...chrome,
  ...settings,
  ...gatewayDetails,
  ...relayAccess,
  ...slash,
  ...bot,
  ...conversation,
  ...dock,
  ...inspector,
  ...agents,
  ...gallery,
  ...statusPod,
  ...mobile,
  ...interactive,
  ...automation,
  ...enKanban,
};
