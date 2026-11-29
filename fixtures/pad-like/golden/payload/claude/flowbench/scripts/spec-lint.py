#!/usr/bin/env python3
import re
import sys

text = open(sys.argv[1], encoding='utf-8').read()
missing = [h for h in ('## Goal', '## Behaviours') if h not in text]
if missing or not re.search(r'^- B\d+:', text, re.M):
    print('spec is missing: ' + (', '.join(missing) or 'a behaviour line'))
    sys.exit(1)
