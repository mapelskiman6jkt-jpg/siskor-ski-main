export interface RubricLevel {
  score: number;
  label: string;
  description: string;
}

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  weight: number; // Bobot dalam persen (total seluruh kriteria = 100)
  scaleMin: number; // Skor minimum kriteria (misal 1 atau 0)
  scaleMax: number; // Skor maksimum kriteria (misal 5, 10, atau 100)
  levels?: RubricLevel[];
}

export interface RubricDefinition {
  rubricId: string;
  title: string;
  description: string;
  createdAtWIB: string;
  updatedAtWIB: string;
  criteria: RubricCriterion[];
  version: number;
}

export interface CriterionScoreResult {
  criterionId: string;
  criterionName: string;
  score: number | null; // Skor aktual pada rentang [scaleMin, scaleMax], null jika tidak dapat dinilai
  scaleMin: number;
  scaleMax: number;
  normalizedScore: number | null; // Skor ternormalisasi 0-100
  weight: number;
  weightedScore: number; // Kontribusi tertimbang terhadap skor akhir 0-100
  gradable: boolean;
  reasoning: string;
  evidence: string;
}
