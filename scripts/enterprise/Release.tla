---------------------------- MODULE Release ----------------------------
CONSTANT EnforceReview, CheckTerms, RetireLink, CheckArchive
VARIABLES ready, current, terms, link, protected, retired, pending, unsafe
vars == <<ready, current, terms, link, protected, retired, pending, unsafe>>
Init == /\ ready \in BOOLEAN
        /\ current = ready
        /\ terms = TRUE
        /\ link = FALSE
        /\ protected = FALSE
        /\ retired = FALSE
        /\ pending = FALSE
        /\ unsafe = FALSE

Reviewed == ready /\ current /\ terms /\ ~protected
Allowed == ~protected /\ (~EnforceReview \/ (ready /\ current)) /\ (~CheckTerms \/ terms)
\* Only saved reviews affect current. A refused write from an old tab leaves vars unchanged.
ReviewChanges == /\ current' = ~current
                 /\ UNCHANGED <<ready, terms, link, protected, retired, pending, unsafe>>
TermsChange == /\ terms' = ~terms
               /\ UNCHANGED <<ready, current, link, protected, retired, pending, unsafe>>
Share == /\ ~pending /\ ~link /\ ~retired /\ Allowed
         /\ link' = TRUE
         /\ unsafe' = ~Reviewed
         /\ UNCHANGED <<ready, current, terms, protected, retired, pending>>
Revoke == /\ ~pending /\ link /\ link' = FALSE /\ retired' = TRUE
          /\ UNCHANGED <<ready, current, terms, protected, pending, unsafe>>
Protect == /\ ~pending /\ ~protected /\ protected' = TRUE
           /\ retired' = (retired \/ link)
           /\ link' = (link /\ ~RetireLink)
           /\ UNCHANGED <<ready, current, terms, pending, unsafe>>
RollBack == /\ ~pending /\ protected /\ protected' = FALSE
            /\ UNCHANGED <<ready, current, terms, link, retired, pending, unsafe>>
ReadLink == /\ ~pending /\ link /\ Allowed
            /\ unsafe' = ~(Reviewed /\ ~retired)
            /\ UNCHANGED <<ready, current, terms, link, protected, retired, pending>>
StartArchive == /\ ~pending /\ Allowed /\ pending' = TRUE
                /\ UNCHANGED <<ready, current, terms, link, protected, retired, unsafe>>
FinishArchive == /\ pending /\ (Allowed \/ ~CheckArchive) /\ pending' = FALSE
                 /\ unsafe' = ~Reviewed
                 /\ UNCHANGED <<ready, current, terms, link, protected, retired>>
WithholdArchive == /\ pending /\ ~Allowed /\ CheckArchive /\ pending' = FALSE
                   /\ UNCHANGED <<ready, current, terms, link, protected, retired, unsafe>>
Next == ReviewChanges \/ TermsChange \/ FinishArchive \/ WithholdArchive
        \/ Share \/ Revoke \/ Protect \/ RollBack \/ ReadLink \/ StartArchive
NoReleaseWithoutReview == ~unsafe
=======================================================================
