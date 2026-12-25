// Fila circular na PSRAM, com um só produtor e um só consumidor (sem trava).
// O item só sai da fila em confirmar(), depois que o site respondeu. Cheia, ela
// recusa o item novo e conta o descarte.
#pragma once
#include <Arduino.h>
#include <atomic>

template <typename T> class Fila {
public:
    bool iniciar(uint32_t capacidade) {
        dados_ = (T *)ps_malloc((size_t)capacidade * sizeof(T));
        cap_ = dados_ ? capacidade : 0;
        return cap_ != 0;
    }
    bool inserir(const T &item) {
        uint32_t w = escrita_.load(std::memory_order_relaxed);
        if (w - leitura_.load(std::memory_order_acquire) >= cap_) {
            descartados_ = descartados_ + 1;
            return false;
        }
        dados_[w % cap_] = item;
        escrita_.store(w + 1, std::memory_order_release);
        return true;
    }
    uint32_t tamanho() const {
        return escrita_.load(std::memory_order_acquire) - leitura_.load(std::memory_order_acquire);
    }
    // Copia até max itens a partir do mais antigo, sem removê-los.
    uint32_t espiar(T *destino, uint32_t max) const {
        uint32_t r = leitura_.load(std::memory_order_relaxed);
        uint32_t n = min(tamanho(), max);
        for (uint32_t i = 0; i < n; i++) destino[i] = dados_[(r + i) % cap_];
        return n;
    }
    // i-ésimo item a partir do mais antigo; vale até ser confirmado.
    const T &ver(uint32_t i) const { return dados_[(leitura_.load(std::memory_order_relaxed) + i) % cap_]; }
    void confirmar(uint32_t n) { leitura_.store(leitura_.load() + n, std::memory_order_release); }
    uint32_t descartados() const { return descartados_; }

private:
    T *dados_ = nullptr;
    uint32_t cap_ = 0;
    std::atomic<uint32_t> escrita_{0}, leitura_{0};
    volatile uint32_t descartados_ = 0;
};
