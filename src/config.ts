export const ROOMS = [
  'Living Room',
  'Kitchen',
  'Bedroom',
  'Bathroom',
  'Hallway',
  'Garden',
  'Dining Room',
  'Office',
] as const;

export const UNKNOWN_SOUND_CLASS = 'Unknown/Uncertain Sound';

export const SOUND_CATEGORIES = [
  'Safety & Emergency',
  'Speech & Voice',
  'Movement & Access',
  'Kitchen & Household',
  'Appliances & Facilities',
  'Media & Leisure',
  'Uncertain',
] as const;

export type SoundCategoryName = (typeof SOUND_CATEGORIES)[number];

export const SOUND_CLASS_CATEGORY_MAP: Record<string, SoundCategoryName> = {
  'Smoke detector, smoke alarm': 'Safety & Emergency',
  'Fire alarm': 'Safety & Emergency',
  'Alarm clock': 'Safety & Emergency',
  Telephone: 'Safety & Emergency',
  'Cell phone': 'Safety & Emergency',
  Ringtone: 'Safety & Emergency',
  'Glass breaking': 'Safety & Emergency',
  'Loud impacts': 'Safety & Emergency',
  'Crying, sobbing': 'Safety & Emergency',

  Speech: 'Speech & Voice',
  Conversation: 'Speech & Voice',
  Cough: 'Speech & Voice',
  Sneeze: 'Speech & Voice',
  Snoring: 'Speech & Voice',
  Laughter: 'Speech & Voice',

  Door: 'Movement & Access',
  Doorbell: 'Movement & Access',
  Knock: 'Movement & Access',
  'Sliding door': 'Movement & Access',
  Cupboard: 'Movement & Access',
  Drawer: 'Movement & Access',
  'Keys jingling': 'Movement & Access',
  Footsteps: 'Movement & Access',
  Chair: 'Movement & Access',
  Squeak: 'Movement & Access',
  'Zipper (clothing)': 'Movement & Access',

  'Frying (food)': 'Kitchen & Household',
  'Water tap, faucet': 'Kitchen & Household',
  'Dishes, pots, and pans': 'Kitchen & Household',
  'Microwave oven': 'Kitchen & Household',
  Blender: 'Kitchen & Household',
  'Coffee maker': 'Kitchen & Household',
  Stove: 'Kitchen & Household',

  'Vacuum cleaner': 'Appliances & Facilities',
  'Washing machine': 'Appliances & Facilities',
  'Toilet flush': 'Appliances & Facilities',
  Shower: 'Appliances & Facilities',
  'Bathtub (filling or washing)': 'Appliances & Facilities',

  Television: 'Media & Leisure',
  Radio: 'Media & Leisure',

  [UNKNOWN_SOUND_CLASS]: 'Uncertain',
};

export function getSoundCategory(soundClass: string): SoundCategoryName {
  if (SOUND_CLASS_CATEGORY_MAP[soundClass]) {
    return SOUND_CLASS_CATEGORY_MAP[soundClass];
  }
  const lower = soundClass.toLowerCase();
  if (lower.includes('unknown') || lower.includes('uncertain')) return 'Uncertain';
  if (lower.includes('smoke') || lower.includes('fire') || lower.includes('glass') || lower.includes('impact') || lower.includes('cry')) {
    return 'Safety & Emergency';
  }
  if (lower.includes('speech') || lower.includes('conversation') || lower.includes('cough') || lower.includes('laugh')) {
    return 'Speech & Voice';
  }
  return 'Movement & Access';
}

export const TARGET_CLASSES = [
  // Door / access sounds
  'Door',
  'Doorbell',
  'Knock',
  'Sliding door',
  'Cupboard',
  'Drawer',
  'Keys jingling',

  // Kitchen / household
  'Frying (food)',
  'Water tap, faucet',
  'Dishes, pots, and pans',
  'Microwave oven',
  'Blender',
  'Coffee maker',
  'Stove',

  // Movement & activity
  'Footsteps',
  'Chair',
  'Squeak',
  'Zipper (clothing)',

  // Alert / safety sounds
  'Smoke detector, smoke alarm',
  'Fire alarm',
  'Alarm clock',
  'Telephone',
  'Cell phone',
  'Ringtone',
  'Glass breaking',
  'Loud impacts',

  // TV / media
  'Television',
  'Radio',

  // Human activity
  'Cough',
  'Sneeze',
  'Snoring',
  'Crying, sobbing',
  'Laughter',
  'Speech',
  'Conversation',

  // Appliances
  'Vacuum cleaner',
  'Washing machine',
  'Toilet flush',
  'Shower',
  'Bathtub (filling or washing)',

  // Low-confidence / ambiguous fallback
  UNKNOWN_SOUND_CLASS,
] as const;

export const SAMPLE_RATE = 16000;
export const CONFIDENCE_THRESHOLD = 0.4;
