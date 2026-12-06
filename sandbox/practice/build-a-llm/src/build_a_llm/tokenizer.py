import re

def tokenize(text: str) -> str:
    preprocessed = re.split(r'([,.:;?_!"()\']|--|\s)', text)
    preprocessed = [item.strip() for item in preprocessed if item.strip()]
    return preprocessed

preprocessed = tokenize(text)
all_tokens = sorted(set[str](preprocessed))
all_tokens.extend(["<|endoftext|>", "<|unk|>"])
vocab = {token:integer for integer,token in enumerate[str](all_tokens)}

class SimpleTokenizer():
    def __init__(self, vocab):
        self.str_to_int = vocab
        self.int_to_str = {i:s for s,i in vocab.items()}

    def encode(self, text):
        preprocessed = re.split(r'([,.:;?_!"()\']|--|\s)', text)
        preprocessed = [item.strip() for item in preprocessed if item.strip()]
        preprocessed = [item if item in self.str_to_int else "<|unk|>" for item in preprocessed]
        ids = [self.str_to_int[s] for s in preprocessed]
        return ids
    
    def decode(self, ids):
        text = " ".join([self.int_to_str[i] for i in ids])
        text = re.sub(r'\s+([,.?!"()\'])', r'\1', text)
        return text

tokenizer = SimpleTokenizer(vocab)
ids = tokenizer.encode(text)
print(ids[:99])
print(tokenizer.decode(ids)[:99])

more_ids = tokenizer.encode("AWSGDGD BSD SGRSDGS DDFSG SFD G")
print(more_ids)
print(tokenizer.decode(more_ids))