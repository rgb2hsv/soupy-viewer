#pragma once
// The threads that loading shares its work out to: one pool for all of it.
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <type_traits>

namespace soupy
{
// How many threads work at once, the one that asks for the work included: 1 does it all there and then. To begin with, two fewer than there are
// cores. Not to be changed while there's work.
void setThreads(unsigned n);
unsigned threads();

// A piece of work, done once: by a thread of the pool, or by one that needs it before any of those got to it. So that work may wait for more work.
class Work
{
  public:
    explicit Work(std::function<void()> does) : fn(std::move(does)) {}
    void run();    // unless another thread has begun it
    void drop();   // it won't begin; if it has, waits
    void finish(); // runs it, or waits for the thread that does
    bool done() const { return state.load(std::memory_order_acquire) == Done; }

  private:
    enum State { Waiting, Running, Done };
    bool claim();
    void end();
    void await();
    std::function<void()> fn;
    std::atomic<State> state = Waiting;
    std::mutex mutex;
    std::condition_variable ended;
};
void share(std::shared_ptr<Work> work); // with one thread, runs it

// What a piece of work gives, or throws. It's over once this is gone.
template <class T>
class Task
{
  public:
    Task() = default;
    template <class Fn>
    explicit Task(Fn fn) : out(std::make_shared<Out>()), work(std::make_shared<Work>([o = out.get(), fn = std::move(fn)]() mutable {
        try {
            o->value.emplace(fn());
        } catch (...) {
            o->failed = std::current_exception();
        }
    }))
    {
        share(work);
    }
    Task(Task &&) = default;
    Task &operator=(Task &&other) noexcept
    {
        if (work) work->drop();
        out = std::move(other.out);
        work = std::move(other.work);
        return *this;
    }
    ~Task()
    {
        if (work) work->drop();
    }
    bool valid() const { return work != nullptr; }
    bool ready() const { return work->done(); }
    T get()
    {
        work->finish();
        const std::shared_ptr<Out> o = std::move(out);
        work.reset();
        if (o->failed) std::rethrow_exception(o->failed);
        return std::move(*o->value);
    }

  private:
    struct Out {
        std::optional<T> value;
        std::exception_ptr failed;
    };
    std::shared_ptr<Out> out;
    std::shared_ptr<Work> work;
};

// fn(from, to) over parts of 0 to n, none under `least` unless there's only one. What a part throws is thrown here, once the rest are over.
void parallelFor(size_t n, const std::function<void(size_t, size_t)> &fn, size_t least = 4096);
} // namespace soupy
