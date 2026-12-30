#include "pool.hpp"

#include <algorithm>
#include <deque>
#include <thread>
#include <vector>

namespace soupy
{
namespace
{
class Pool
{
  public:
    Pool() { start(std::max(3u, std::thread::hardware_concurrency()) - 2); }
    ~Pool() { stop(); }
    void start(unsigned n)
    {
        stop();
        count = std::max(1u, n);
        stopping = false;
        for (unsigned k = 1; k < count; k++) workers.emplace_back([this] { serve(); });
    }
    void add(std::shared_ptr<Work> work)
    {
        {
            std::lock_guard lock(mutex);
            queue.push_back(std::move(work));
        }
        more.notify_one();
    }
    std::atomic<unsigned> count = 1;

  private:
    void stop()
    {
        {
            std::lock_guard lock(mutex);
            stopping = true;
        }
        more.notify_all();
        for (std::thread &t : workers) t.join();
        workers.clear();
        queue.clear();
    }
    void serve()
    {
        for (;;) {
            std::shared_ptr<Work> work;
            {
                std::unique_lock lock(mutex);
                more.wait(lock, [&] { return stopping || !queue.empty(); });
                if (stopping) return;
                work = std::move(queue.front());
                queue.pop_front();
            }
            work->run();
        }
    }
    std::mutex mutex;
    std::condition_variable more;
    std::deque<std::shared_ptr<Work>> queue;
    std::vector<std::thread> workers;
    bool stopping = false;
};
Pool &pool()
{
    static Pool p;
    return p;
}
} // namespace

void setThreads(unsigned n) { pool().start(n); }
unsigned threads() { return pool().count; }

bool Work::claim()
{
    State waiting = Waiting;
    return state.compare_exchange_strong(waiting, Running, std::memory_order_acq_rel);
}
void Work::end()
{
    fn = nullptr; // and what it holds
    {
        std::lock_guard lock(mutex);
        state.store(Done, std::memory_order_release);
    }
    ended.notify_all();
}
void Work::await()
{
    std::unique_lock lock(mutex);
    ended.wait(lock, [&] { return done(); });
}
void Work::run()
{
    if (!claim()) return;
    fn();
    end();
}
void Work::finish()
{
    run();
    await();
}
void Work::drop()
{
    if (claim()) end();
    else await();
}
void share(std::shared_ptr<Work> work)
{
    if (threads() == 1) work->run();
    else pool().add(std::move(work));
}

void parallelFor(size_t n, const std::function<void(size_t, size_t)> &fn, size_t least)
{
    // More parts than threads, as some take longer than others.
    const size_t most = threads(), parts = most == 1 ? 1 : std::min(most * 4, n / std::max<size_t>(1, least));
    if (parts < 2) {
        if (n) fn(0, n);
        return;
    }
    std::atomic<size_t> next = 0;
    std::mutex mutex;
    std::exception_ptr failed;
    const auto take = [&] {
        for (size_t k = next++; k < parts; k = next++) {
            try {
                fn(n * k / parts, n * (k + 1) / parts);
            } catch (...) {
                next = parts;
                std::lock_guard lock(mutex);
                if (!failed) failed = std::current_exception();
            }
        }
    };
    std::vector<std::shared_ptr<Work>> others;
    for (size_t t = 1; t < std::min(most, parts); t++) share(others.emplace_back(std::make_shared<Work>(take)));
    take();
    for (const auto &w : others) w->drop(); // those that haven't begun have nothing left to do
    if (failed) std::rethrow_exception(failed);
}
} // namespace soupy
