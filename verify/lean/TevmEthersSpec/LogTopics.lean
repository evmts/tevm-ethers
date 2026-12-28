-- Topic identities after case normalization. An empty alternatives list is a wildcard.
namespace TevmEthersSpec.LogTopics

abbrev Rule := List Nat

/-- JS topic entries after normalization of concrete strings to topic ids. -/
inductive Entry where
  | absent
  | nullValue
  | alternatives (values : Rule)

def normalize : Entry → Rule
  | .absent | .nullValue => []
  | .alternatives values => values

def accepts : List Rule → List Nat → Bool
  | [], _ => true
  | _ :: _, [] => false
  | r :: rs, x :: xs => (r.isEmpty || r.contains x) && accepts rs xs

-- The transport only receives concrete positions before the first wildcard.
def concrete : List Rule → List Rule
  | [] => []
  | r :: rs => if r.isEmpty then [] else r :: concrete rs

end TevmEthersSpec.LogTopics
