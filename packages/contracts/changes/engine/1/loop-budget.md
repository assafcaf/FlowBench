A compiled plan's loop may carry `maxTokens`, the token budget of what the steps it runs over spend (ADR-0069, FLOW-172). Optional: a plan without it reads as before.
 A loop halt may carry `budget {spent, limit}` when its budget ended it.
