// Tokens de la « Charte LinkedIn » (design system), adaptés à un dashboard écran.
// Une seule matière blanche, lumière en haut à gauche, texte noir, un seul accent : l'acier.

export const C = {
  scene:   '#FAF9F8', // fond et matière de tous les objets
  lumiere: '#FFFFFF', // reflets, à 85 %
  creux:   '#EFEDEC', // intérieur des creux
  ombre:   '#1C1C1E', // ombres, toujours en transparence
  texte2:  '#5C5C5E', // annotations, sources
  encre:   '#141414', // titres et texte
  acier:   '#4F6D8C', // accent unique
}

// Séries catégorielles : l'acier en tête, puis des neutres séparés par la luminosité
// (validé : ΔE ≥ 15 entre voisins, y compris en daltonisme). Ordre fixe, jamais cyclé.
export const SERIES = ['#4F6D8C', '#2B2B2D', '#9A9796', '#5F5D5C', '#7C93AC', '#C4C1BF', '#344B63', '#B0ADAB']

// Clusters : deux familles de teintes, l'acier et le violet #7E22CE, chacune
// déclinée en clair et en foncé, alternées avec des neutres. Deux clusters voisins
// dans l'ordre n'ont jamais la même couleur. 12 teintes : HDBSCAN choisit seul le
// nombre de clusters. Réservé à la vue des clusters.
export const CLUSTER_SERIES = [
  '#4F6D8C', // acier
  '#7E22CE', // violet
  '#2B2B2D', // encre
  '#C7B6DE', // violet clair, pastel
  '#7C93AC', // acier clair
  '#581C87', // violet foncé
  '#9A9796', // gris
  '#9D84C2', // violet moyen, adouci
  '#344B63', // acier foncé
  '#5F5D5C', // gris foncé
  '#A9BCCE', // acier pastel
  '#3B1466', // violet profond
]

// Rampe séquentielle (une teinte, du clair au foncé) pour les données ordinales (1★ → 5★)
export const STEEL_RAMP = ['#C9D3DD', '#A3B5C7', '#7C93AC', '#4F6D8C', '#344B63']

export const FONT = '"Geist", "Inter", system-ui, sans-serif'
export const MONO = '"Geist Mono", ui-monospace, monospace'

// Habillage commun des graphiques Recharts : grille et axes en retrait
export const GRID = { stroke: C.creux, strokeDasharray: '0', vertical: false }
export const AXIS = {
  stroke: 'transparent',
  tickLine: false,
  tick: { fontSize: 12, fill: C.texte2, fontFamily: FONT },
}
export const LEGEND = {
  iconType: 'circle',
  iconSize: 9,
  wrapperStyle: { fontSize: 13, color: C.texte2, fontFamily: FONT, paddingTop: 8 },
  formatter: v => <span style={{ color: C.texte2 }}>{v}</span>,
}
export const TOOLTIP_BOX = {
  background: C.scene,
  border: 'none',
  borderRadius: 10,
  boxShadow: '-3px -3px 5px rgba(255,255,255,0.85), 5px 5px 8px rgba(28,28,30,0.16)',
  padding: '10px 14px',
  fontSize: 13,
  fontFamily: FONT,
  color: C.encre,
}
export const TT = {
  contentStyle: TOOLTIP_BOX,
  itemStyle: { color: C.encre, padding: 0 },
  labelStyle: { color: C.texte2, marginBottom: 4 },
  cursor: { fill: 'rgba(28,28,30,0.04)' },
}
