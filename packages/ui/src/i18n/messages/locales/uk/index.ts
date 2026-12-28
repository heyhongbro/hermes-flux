import type { I18nKey } from '../../../index.js';
import { agents } from './agents.js';
import { automation } from './automation.js';
import { enKanban } from '../../kanban.js';
import { bot } from './bot.js';
import { chrome } from './chrome.js';
import { conversation } from './conversation.js';
import { dock } from './dock.js';
import { gallery } from './gallery.js';
import { gatewayDetails } from './gatewayDetails.js';
import { inspector } from './inspector.js';
import { interactive } from './interactive.js';
import { mobile } from './mobile.js';
import { relayAccess } from './relayAccess.js';
import { settings } from './settings.js';
import { slash } from './slash.js';
import { statusPod } from './statusPod.js';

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
