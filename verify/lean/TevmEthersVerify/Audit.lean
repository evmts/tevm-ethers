/-
  TevmEthersVerify.Audit

  `#audit_proof thm` fails the build unless `thm` depends on nothing beyond Lean's
  three standard axioms. `sorryAx`, `Lean.ofReduceBool` (`native_decide`), and any
  project-declared axiom are rejected.
-/
import Lean

open Lean Elab Command

namespace TevmEthersVerify

elab "#audit_proof " id:ident : command => do
  let name ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
  let axioms ← collectAxioms name
  for a in axioms do
    unless a == ``propext || a == ``Classical.choice || a == ``Quot.sound do
      throwError "#audit_proof: {name} depends on non-standard axiom {a}"

end TevmEthersVerify
