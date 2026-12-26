-- Topic identities after case normalization. An empty alternatives list is a wildcard.
namespace TevmEthersSpec.LogTopics

abbrev Rule := List Nat

def accepts : List Rule → List Nat → Bool
  | [], _ => true
  | _ :: _, [] => false
  | r :: rs, x :: xs => (r.isEmpty || r.contains x) && accepts rs xs

-- The transport only receives concrete positions before the first wildcard.
def concrete : List Rule → List Rule
  | [] => []
  | r :: rs => if r.isEmpty then [] else r :: concrete rs

end TevmEthersSpec.LogTopics
