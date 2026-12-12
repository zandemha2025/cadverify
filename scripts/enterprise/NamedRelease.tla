--------------------------- MODULE NamedRelease ----------------------------
CONSTANT CheckIdentity, CheckAgain, CheckDuplicate, CheckTarget, CheckSlot
Rights == {"zip", "cad", "price", "reply"}
Causes == {"review", "contact", "revision", "issuer", "revoked", "expired", "quality", "policy"}
VARIABLES mode, rights, pending, unsafe
vars == <<mode, rights, pending, unsafe>>
Init == /\ mode = "active"
        /\ rights \in SUBSET Rights
        /\ pending = "idle"
        /\ unsafe = FALSE

Current == mode = "active"
Allowed(field) == Current /\ (field = "preview" \/ field \in rights)
Immediate == \E field \in {"preview", "price", "reply"}, named \in BOOLEAN :
             /\ pending = "idle"
             /\ Allowed(field) /\ (named \/ ~CheckIdentity)
             /\ unsafe' = ~(Current /\ named /\ (field = "preview" \/ field \in rights))
             /\ UNCHANGED <<mode, rights, pending>>
Start == \E field \in {"zip", "cad"}, named \in BOOLEAN :
         /\ pending = "idle"
         /\ Allowed(field) /\ (named \/ ~CheckIdentity)
         /\ pending' = field
         /\ unsafe' = ~named
         /\ UNCHANGED <<mode, rights>>
Close == \E matchesBid \in BOOLEAN :
         /\ Current /\ pending = "idle" /\ "reply" \in rights
         /\ matchesBid \/ ~CheckTarget
         /\ mode' = "closed"
         /\ unsafe' = ~matchesBid
         /\ UNCHANGED <<rights, pending>>
Replay == \E sameRequest \in BOOLEAN :
          /\ mode = "closed" /\ pending = "idle"
          /\ sameRequest \/ ~CheckDuplicate
          /\ unsafe' = ~sameRequest
          /\ UNCHANGED <<mode, rights, pending>>
Lapse == /\ (Current \/ mode = "closed")
         /\ mode' \in IF pending = "idle" THEN Causes ELSE {"expired"}
         /\ UNCHANGED <<rights, pending, unsafe>>
Fresh == /\ mode = "revoked" /\ pending = "idle"
         /\ mode' = "other"
         /\ UNCHANGED <<rights, pending, unsafe>>
Renew == /\ mode \in {"active", "closed", "revoked", "other"} /\ pending = "idle"
         /\ mode # "other" \/ ~CheckSlot
         /\ mode' = "superseded"
         /\ unsafe' = (mode = "other")
         /\ UNCHANGED <<rights, pending>>
Finish == /\ pending # "idle"
          /\ (~CheckAgain \/ Allowed(pending))
          /\ unsafe' = ~(Current /\ pending \in rights)
          /\ pending' = "idle"
          /\ UNCHANGED <<mode, rights>>
Refuse == /\ pending # "idle" /\ ~Current /\ CheckAgain
          /\ pending' = "idle"
          /\ UNCHANGED <<mode, rights, unsafe>>
Closed == /\ ~Current /\ pending = "idle" /\ UNCHANGED vars
Next == Fresh \/ Renew \/ Close \/ Replay \/ Immediate \/ Start \/ Lapse \/ Finish \/ Refuse \/ Closed
NamedCurrentOnly == ~unsafe
===========================================================================
