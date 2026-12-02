import { useState, useEffect } from 'react'

const REFRESH_MS = 30_000

// Cache partagé entre composants et entre onglets : la dernière réponse de chaque URL
// est gardée en mémoire. Un graphique remonté (changement d'onglet, de produit déjà
// consulté) s'affiche donc tout de suite, sans repasser par « Chargement… ».
const cache = new Map()   // url -> { text, data }

// Rafraîchissement en arrière-plan : les données affichées restent en place pendant
// le chargement et ne sont remplacées que lorsque la nouvelle réponse est prête.
// - réponse identique à la précédente : rien ne change (pas de re-rendu, pas de
//   ré-animation des graphiques, pas de recalcul de la scène 3D) ;
// - erreur réseau ou API occupée : on garde les données précédentes ; `fallback`
//   n'est utilisé que s'il n'y a encore rien à afficher.
export default function useFetch(url, { fallback = null } = {}) {
  const [data, setData] = useState(() => (url && cache.has(url) ? cache.get(url).data : null))

  useEffect(() => {
    if (!url) return
    let alive = true
    let busy = false
    // URL changée : on affiche tout de suite sa version en cache si elle existe,
    // sinon on garde l'ancien graphique jusqu'à l'arrivée des nouvelles données.
    if (cache.has(url)) setData(cache.get(url).data)

    const run = async () => {
      if (busy) return                       // pas deux requêtes en parallèle pour la même URL
      busy = true
      try {
        const r = await fetch(url)
        if (!r.ok) throw new Error(r.status)
        const text = await r.text()
        const prev = cache.get(url)
        if (prev?.text === text) { if (alive) setData(prev.data); return }
        const parsed = JSON.parse(text)
        cache.set(url, { text, data: parsed })
        if (alive) setData(parsed)
      } catch {
        if (alive && !cache.has(url)) setData(d => d ?? fallback)
      } finally {
        busy = false
      }
    }
    run()
    const id = setInterval(run, REFRESH_MS)
    return () => { alive = false; clearInterval(id) }
  }, [url])

  return data
}
