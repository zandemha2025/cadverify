---------------------------- MODULE Release ----------------------------
CONSTANT EnforceReview, RetireLink, CheckArchive
VARIABLES ready, current, link, protected, retired, pending, unsafe
vars == <<ready, current, link, protected, retired, pending, unsafe>>
Init == /\ ready \in BOOLEAN
        /\ current = ready
        /\ link = FALSE
        /\ protected = FALSE
        /\ retired = FALSE
        /\ pending = FALSE
        /\ unsafe = FALSE

Allowed == ~protected /\ (~EnforceReview \/ (ready /\ current))
ReviewChanges == /\ current' = ~current
                 /\ UNCHANGED <<ready, link, protected, retired, pending, unsafe>>
Share == /\ ~pending /\ ~link /\ ~retired /\ Allowed
         /\ link' = TRUE
         /\ unsafe' = ~(ready /\ current /\ ~protected)
         /\ UNCHANGED <<ready, current, protected, retired, pending>>
Revoke == /\ ~pending /\ link /\ link' = FALSE /\ retired' = TRUE
          /\ UNCHANGED <<ready, current, protected, pending, unsafe>>
Protect == /\ ~pending /\ ~protected /\ protected' = TRUE
           /\ retired' = (retired \/ link)
           /\ link' = (link /\ ~RetireLink)
           /\ UNCHANGED <<ready, current, pending, unsafe>>
RollBack == /\ ~pending /\ protected /\ protected' = FALSE
            /\ UNCHANGED <<ready, current, link, retired, pending, unsafe>>
ReadLink == /\ ~pending /\ link /\ Allowed
            /\ unsafe' = ~(ready /\ current /\ ~protected /\ ~retired)
            /\ UNCHANGED <<ready, current, link, protected, retired, pending>>
StartArchive == /\ ~pending /\ Allowed /\ pending' = TRUE
                /\ UNCHANGED <<ready, current, link, protected, retired, unsafe>>
FinishArchive == /\ pending /\ (Allowed \/ ~CheckArchive) /\ pending' = FALSE
                 /\ unsafe' = ~(ready /\ current /\ ~protected)
                 /\ UNCHANGED <<ready, current, link, protected, retired>>
WithholdArchive == /\ pending /\ ~Allowed /\ CheckArchive /\ pending' = FALSE
                   /\ UNCHANGED <<ready, current, link, protected, retired, unsafe>>
Next == ReviewChanges \/ FinishArchive \/ WithholdArchive
        \/ Share \/ Revoke \/ Protect \/ RollBack \/ ReadLink \/ StartArchive
NoReleaseWithoutReview == ~unsafe
=======================================================================
