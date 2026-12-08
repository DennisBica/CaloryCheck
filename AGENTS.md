# CaloryCheck – Agent Rules

## Git & Branches
- Committa aldrig direkt till `main` och kör aldrig `git push --force`.
- Skapa alltid en ny branch från uppdaterad `main` för varje GitHub Issue, t.ex. `issue-<nr>-<kort-namn>`.
- Håll varje branch fokuserad på exakt det som står i issuen — refaktorera inte orelaterad kod.

## Bygg & Verifiering
- Kör alltid `npm run build` (och relevanta tester med `npm test` om de berörs) innan du avslutar en uppgift eller skapar en PR.
- Rapportera exakt vilka kommandon du körde och deras utfall.

## App-kontext (iOS PWA)
- Appen är en Next.js PWA som primärt används på iPhone (Safari, Add to Home Screen) i Local-Only-läge med IndexedDB.
- Prioritera mobilergonomi (enhandshantering, tydliga touch-ytor) och bryt inte offline-lagring eller JSON-export.