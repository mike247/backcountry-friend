export interface Forecast {
  id: number;
  lastEdited: string; // ISO 8601 datetime string
  created: string; // ISO 8601 datetime string
  validPeriod: string; // e.g., "48hrs"
  regionId: number;
  forecaster: string;
  altitudeDanger: AltitudeDanger[];
  avalancheDangers: (AvalancheDanger | null)[];
  importantInformation: string;
  additionalInformation: AdditionalInformation[];
  metserviceForecastLink: string;
}

interface AltitudeDanger {
  rating: number;
  description: string;
  altitudeFrom?: number;
  altitudeTo?: number;
}

interface AvalancheDanger {
  priority: string;
  priority_level: number;
  description: string;
  time: AvalancheTime;
  trend: "Increasing" | "Decreasing" | "NoChange" | string; // Extendable
  character: AvalancheCharacter;
  likelihood: number;
  size: number;
  aspects: AvalancheAspects;
}

interface AvalancheTime {
  start: string; // e.g., "00:00:00"
  end: string; // e.g., "00:00:00"
  isAllDay: boolean;
}

interface AvalancheCharacter {
  title: string;
  iconUrl: string;
}

interface AvalancheAspects {
  [key: string]: AspectDirections;
}

interface AspectDirections {
  [direction: string]: number; // e.g., "n", "ne", "e", "se", "s", etc.
}

interface AdditionalInformation {
  title: string;
  content: string | null;
  icon: string;
  forecastImages?: ForecastImage[];
}

interface ForecastImage {
  [key: string]: string;
}
