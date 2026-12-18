// The Settings page: cards in two columns (one on a phone). One module per card.
import { speechCard, claudeCard } from './settings-connections.js';
import { modelCard } from './settings-model-card.js';
import { peopleCard, tagsCard } from './settings-labels.js';
import { typesCard } from './settings-types.js';

document.getElementById('cards').replaceChildren(speechCard(), claudeCard(), modelCard(), peopleCard(), tagsCard(), typesCard());
