------------------------ MODULE ReleaseAuthority -------------------------
CONSTANT CheckReviewer, CheckIssuer, CheckCurrent, CheckEvidence
Seats == {"engineering", "quality", "purchasing"}
Reviewers == {"first", "second", "third"}
Actors == Reviewers \cup {"previousEditor", "issuer"}
EvidenceLoss == {"missing", "replaced", "newHold"}
AuthorityLoss == {"superseded", "revoked", "expired", "policy", "role"}
VARIABLES signed, mode, unsafe
vars == <<signed, mode, unsafe>>
Init == /\ signed = [seat \in Seats |-> "vacant"]
        /\ mode = "current"
        /\ unsafe = FALSE

Signers == {signed[seat] : seat \in Seats}
Complete == "vacant" \notin Signers
Independent(actor) == actor \in Reviewers /\ actor \notin Signers
Approve == \E actor \in Reviewers \cup {"previousEditor"}, seat \in Seats :
           /\ signed[seat] = "vacant"
           /\ (~CheckReviewer \/ Independent(actor))
           /\ signed' = [signed EXCEPT ![seat] = actor]
           /\ unsafe' = ~Independent(actor)
           /\ UNCHANGED mode
Lapse == /\ Complete /\ mode = "current"
         /\ mode' \in (AuthorityLoss \cup EvidenceLoss)
         /\ UNCHANGED <<signed, unsafe>>
Release == \E issuer \in Actors :
           /\ Complete
           /\ (~CheckIssuer \/ (issuer \notin Signers /\ issuer # "previousEditor"))
           /\ (~CheckCurrent \/ mode \notin AuthorityLoss)
           /\ (~CheckEvidence \/ mode \notin EvidenceLoss)
           /\ unsafe' = ~(mode = "current" /\ issuer = "issuer" /\ Signers = Reviewers)
           /\ UNCHANGED <<signed, mode>>
Held == /\ mode # "current" /\ UNCHANGED vars
Next == Approve \/ Lapse \/ Release \/ Held
IndependentAndCurrent == ~unsafe
=========================================================================
